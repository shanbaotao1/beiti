import { useEffect, useMemo, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { getQuestionsByBank } from '../store/questions'
import { getProgressMap, markProgress } from '../store/progress'
import { recordWrong, graduateWrong } from '../store/wrong'
import type { Question } from '../types'
import QuestionCard from '../components/QuestionCard'
import ProgressBar from '../components/ProgressBar'

/** 每个题库记住「上次背到哪一题」（存 questionId，避免题库变动导致错位） */
const studyPosKey = (bankId: string) => `beiti:study-pos:${bankId}`

export default function StudyPage() {
  const { bankId = '' } = useParams()
  const navigate = useNavigate()
  const [questions, setQuestions] = useState<Question[]>([])
  const [progress, setProgress] = useState<Map<string, { covered: boolean }>>(new Map())
  const [idx, setIdx] = useState(0)
  const [flipped, setFlipped] = useState(false)
  // 直接显示答案：第一遍通读背诵用（答案绿色高亮 + 解析同屏）；关闭则回到「点按翻面」自测模式
  const [showAnswer, setShowAnswer] = useState(true)
  const [selected, setSelected] = useState<string[]>([])
  // 背完一轮回到第 1 题时给个提示
  const [roundDone, setRoundDone] = useState(false)

  useEffect(() => {
    let alive = true
    ;(async () => {
      const qs = await getQuestionsByBank(bankId)
      const pm = await getProgressMap(bankId)
      if (!alive) return
      setQuestions(qs)
      setProgress(new Map([...pm].map(([k, v]) => [k, { covered: v.covered }])))
      // 恢复上次背题位置（接着上次那题继续）
      const savedId = localStorage.getItem(studyPosKey(bankId))
      if (savedId) {
        const i = qs.findIndex((x) => x.id === savedId)
        if (i >= 0) {
          // 上次停在最后一题、且所有题都已覆盖 = 上一轮已背完，
          // 应从第 1 题重新开始，而不是永远卡在最后一题回不去
          const allCovered = qs.every((x) => pm.get(x.id)?.covered)
          if (i === qs.length - 1 && allCovered) {
            setIdx(0)
            if (qs[0]) localStorage.setItem(studyPosKey(bankId), qs[0].id)
          } else {
            setIdx(i)
          }
        }
      }
    })()
    return () => {
      alive = false
    }
  }, [bankId])

  const q = questions[idx]

  // 进入新题时重置状态
  useEffect(() => {
    setFlipped(false)
    setSelected([])
  }, [idx, q?.id])

  // 直接显示答案模式：始终展开；否则按翻面状态
  const revealed = flipped || showAnswer

  const coveredCount = useMemo(
    () => questions.filter((qq) => progress.get(qq.id)?.covered).length,
    [questions, progress]
  )

  // 「背完一轮」提示 3 秒后自动消失
  // 注意：这个 Hook 必须放在下方 `if (questions.length === 0) return` 之前，
  // 否则首屏空数据跳过它、有数据后多出一个 Hook，会触发白屏
  useEffect(() => {
    if (!roundDone) return
    const t = setTimeout(() => setRoundDone(false), 3000)
    return () => clearTimeout(t)
  }, [roundDone])

  if (questions.length === 0) {
    return (
      <div className="safe-top flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <span className="text-4xl">🃏</span>
        <p className="text-slate-500">该题库还没有题目，请先导入。</p>
        <button onClick={() => navigate('/import')} className="rounded-xl bg-brand px-5 py-2 text-white">
          去导入
        </button>
      </div>
    )
  }

  const toggle = (key: string) => {
    setSelected((prev) => {
      if (q.type === 'multiple') {
        return prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
      }
      return [key]
    })
  }

  // 跳转到指定题并记住位置，下次进入接着背
  // 越过最后一题 = 背完一轮：回到第 1 题重新开始，避免卡死在最后一题
  const go = (i: number) => {
    if (questions.length === 0) return
    const target = i >= questions.length ? 0 : Math.max(0, Math.min(i, questions.length - 1))
    if (i >= questions.length) setRoundDone(true)
    setIdx(target)
    const qq = questions[target]
    if (qq) localStorage.setItem(studyPosKey(bankId), qq.id)
  }

  const markKnow = async () => {
    await markProgress(q.id, bankId, true, 'know')
    await graduateWrong(q.id) // 会了就从错题本毕业
    setProgress((prev) => new Map(prev).set(q.id, { covered: true }))
    go(idx + 1)
  }
  const markUnknown = async () => {
    await markProgress(q.id, bankId, true, 'unknown')
    await recordWrong(q.id, bankId, selected.join(','))
    setProgress((prev) => new Map(prev).set(q.id, { covered: true }))
    go(idx + 1)
  }
  const next = () => go(idx + 1)
  const prev = () => go(idx - 1)

  return (
    <div className="safe-top flex h-full flex-col bg-slate-100">
      <div className="flex items-center gap-2 px-4 pt-3">
        <button onClick={() => navigate(-1)} className="text-brand">
          ‹ 返回
        </button>
        <span className="text-sm text-slate-400">
          第 {idx + 1} / {questions.length} 题
        </span>
        <button
          onClick={() => go(0)}
          disabled={idx === 0}
          className="rounded-full border border-slate-200 px-2 py-1 text-xs text-slate-500 disabled:opacity-40"
        >
          ⟲ 从头
        </button>
        <button
          onClick={() => setShowAnswer((v) => !v)}
          className={`ml-auto rounded-full px-3 py-1 text-xs font-medium ${
            showAnswer
              ? 'bg-brand/10 text-brand'
              : 'bg-slate-200 text-slate-500'
          }`}
        >
          {showAnswer ? '👁 直接显示答案：开' : '🙈 直接显示答案：关'}
        </button>
      </div>
      {roundDone && (
        <div className="mx-4 mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
          🎉 已背完一轮，自动回到第 1 题，可以重新再背一遍
        </div>
      )}
      <div className="px-4 pt-2">
        <ProgressBar value={coveredCount} total={questions.length} label="已覆盖" />
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        <QuestionCard question={q} selected={selected} revealed={revealed} onToggle={toggle} />
        {!revealed && (
          <button
            onClick={() => setFlipped(true)}
            className="mt-4 w-full rounded-xl border border-brand py-3 font-medium text-brand"
          >
            显示答案 / 翻面
          </button>
        )}
        {revealed && (
          <div className="mt-4 grid grid-cols-2 gap-3">
            <button
              onClick={markUnknown}
              className="rounded-xl border border-rose-400 py-3 font-semibold text-rose-600"
            >
              不会（入错题）
            </button>
            <button
              onClick={markKnow}
              className="rounded-xl bg-brand py-3 font-semibold text-white"
            >
              会了
            </button>
          </div>
        )}
      </div>

      <div className="flex gap-3 border-t border-slate-200 bg-white p-3">
        <button
          onClick={prev}
          disabled={idx === 0}
          className="flex-1 rounded-xl border border-slate-200 py-3 text-slate-600 disabled:opacity-40"
        >
          上一题
        </button>
        <button
          onClick={next}
          disabled={idx === questions.length - 1}
          className="flex-1 rounded-xl bg-slate-800 py-3 font-medium text-white disabled:opacity-40"
        >
          下一题
        </button>
      </div>
    </div>
  )
}
