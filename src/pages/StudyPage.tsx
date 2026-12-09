import { useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { getQuestionsByBank } from '../store/questions'
import { getProgressMap, markProgress } from '../store/progress'
import { recordWrong, graduateWrong } from '../store/wrong'
import type { Question } from '../types'
import { QTYPE_LABEL } from '../types'
import QuestionCard from '../components/QuestionCard'
import ProgressBar from '../components/ProgressBar'

/** 每个题库记住上次滚动位置（scrollTop，px） */
const scrollKey = (bankId: string) => `beiti:study-scroll:${bankId}`
/** 每批渲染的题数：883 题一次全渲染会卡，分批 + 滑到底自动加载 */
const PAGE_SIZE = 50
/** 估算单题平均高度，用于按 scrollTop 反推需要预加载多少题 */
const AVG_Q_HEIGHT = 260

export default function StudyPage() {
  const { bankId = '' } = useParams()
  const navigate = useNavigate()

  const [questions, setQuestions] = useState<Question[]>([])
  // 每题覆盖结果：qid -> 'know' | 'unknown'
  const [progress, setProgress] = useState<Record<string, 'know' | 'unknown'>>({})
  const [showAnswer, setShowAnswer] = useState(true) // 全局：答案直接展开
  const [revealedSet, setRevealedSet] = useState<Set<string>>(new Set()) // 全局关闭时，单独展开的题
  const [selectedMap, setSelectedMap] = useState<Record<string, string[]>>({}) // 每题选项
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)

  const listRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const restoredRef = useRef(false)
  const scrollTickRef = useRef(0)

  // 加载题库 + 进度 + 恢复滚动位置
  useEffect(() => {
    let alive = true
    ;(async () => {
      const qs = await getQuestionsByBank(bankId)
      const pm = await getProgressMap(bankId)
      if (!alive) return
      setQuestions(qs)
      const m: Record<string, 'know' | 'unknown'> = {}
      pm.forEach((p, qid) => {
        if (p.covered) m[qid] = p.lastResult
      })
      setProgress(m)
      // 按上次 scrollTop 估算需要预加载的题数，否则恢复到一半时列表高度不够
      const saved = Number(localStorage.getItem(scrollKey(bankId)) || 0)
      if (saved > 0) {
        setVisibleCount(Math.min(qs.length, Math.max(PAGE_SIZE, Math.floor(saved / AVG_Q_HEIGHT) + 30)))
      }
    })()
    return () => {
      alive = false
    }
  }, [bankId])

  // 切换题库时复位滚动恢复标记与分批计数
  useEffect(() => {
    restoredRef.current = false
    setVisibleCount(PAGE_SIZE)
    setRevealedSet(new Set())
    setSelectedMap({})
  }, [bankId])

  // 数据/可见题数就绪后，恢复滚动位置（只恢复一次）
  useEffect(() => {
    if (restoredRef.current || questions.length === 0) return
    const saved = Number(localStorage.getItem(scrollKey(bankId)) || 0)
    if (saved <= 0) {
      restoredRef.current = true
      return
    }
    restoredRef.current = true
    requestAnimationFrame(() => {
      if (listRef.current) listRef.current.scrollTop = saved
    })
  }, [bankId, questions.length, visibleCount])

  // 无限滚动：底部哨兵进入视口就加载下一批
  useEffect(() => {
    const sentinel = sentinelRef.current
    const root = listRef.current
    if (!sentinel || !root) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          setVisibleCount((c) => Math.min(c + PAGE_SIZE, questions.length))
        }
      },
      { root, rootMargin: '300px' }
    )
    io.observe(sentinel)
    return () => io.disconnect()
  }, [questions.length, visibleCount])

  const coveredCount = useMemo(() => Object.keys(progress).length, [progress])
  const allDone = questions.length > 0 && coveredCount >= questions.length

  // 滚动时节流保存位置
  const onScroll = () => {
    const now = Date.now()
    if (now - scrollTickRef.current < 200) return
    scrollTickRef.current = now
    const top = listRef.current?.scrollTop ?? 0
    localStorage.setItem(scrollKey(bankId), String(top))
  }

  const scrollToTop = () => {
    listRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
    localStorage.setItem(scrollKey(bankId), '0')
  }

  const toggleReveal = (id: string) => {
    setRevealedSet((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleGlobalAnswer = () => {
    setShowAnswer((v) => !v)
    setRevealedSet(new Set()) // 切换时收起所有单独展开的题
  }

  const toggleOption = (q: Question, key: string) => {
    setSelectedMap((prev) => {
      const cur = prev[q.id] || []
      const next =
        q.type === 'multiple'
          ? cur.includes(key)
            ? cur.filter((k) => k !== key)
            : [...cur, key]
          : [key]
      return { ...prev, [q.id]: next }
    })
  }

  const markKnow = async (id: string) => {
    await markProgress(id, bankId, true, 'know')
    await graduateWrong(id)
    setProgress((prev) => ({ ...prev, [id]: 'know' }))
  }
  const markUnknown = async (id: string) => {
    await markProgress(id, bankId, true, 'unknown')
    await recordWrong(id, bankId, (selectedMap[id] || []).join(','))
    setProgress((prev) => ({ ...prev, [id]: 'unknown' }))
  }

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

  const shown = questions.slice(0, visibleCount)

  return (
    <div className="safe-top flex h-full flex-col bg-slate-100">
      {/* 顶部固定栏 */}
      <div className="border-b border-slate-200 bg-white px-4 pt-3 pb-2">
        <div className="flex items-center gap-2">
          <button onClick={() => navigate(-1)} className="text-brand">
            ‹ 返回
          </button>
          <h1 className="text-base font-semibold text-slate-800">背题</h1>
          <button
            onClick={scrollToTop}
            className="rounded-full border border-slate-200 px-2 py-1 text-xs text-slate-500"
          >
            ↑ 顶部
          </button>
          <button
            onClick={toggleGlobalAnswer}
            className={`ml-auto rounded-full px-3 py-1 text-xs font-medium ${
              showAnswer ? 'bg-brand/10 text-brand' : 'bg-slate-200 text-slate-500'
            }`}
          >
            {showAnswer ? '👁 全部答案：开' : '🙈 全部答案：关'}
          </button>
        </div>
        <div className="mt-2">
          <ProgressBar
            value={coveredCount}
            total={questions.length}
            label={`已覆盖 ${coveredCount}/${questions.length}`}
          />
        </div>
        {allDone && (
          <div className="mt-2 rounded-lg bg-emerald-50 px-3 py-1.5 text-xs text-emerald-700">
            🎉 本轮已全部覆盖，可继续下滑复习，或点「↑ 顶部」从头再来
          </div>
        )}
      </div>

      {/* 连续滚动列表 */}
      <div ref={listRef} onScroll={onScroll} className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {shown.map((q, i) => {
          const revealed = showAnswer || revealedSet.has(q.id)
          const result = progress[q.id]
          return (
            <div key={q.id}>
              <div className="mb-1.5 flex items-center gap-2 text-xs">
                <span className="rounded bg-slate-200 px-2 py-0.5 font-medium text-slate-600">
                  第 {i + 1} 题
                </span>
                <span className="text-slate-400">{QTYPE_LABEL[q.type]}</span>
                {result === 'know' && <span className="text-emerald-600">✓ 已会</span>}
                {result === 'unknown' && (
                  <span className="text-rose-600">✗ 不会 · 已入错题</span>
                )}
              </div>
              <QuestionCard
                question={q}
                selected={selectedMap[q.id] || []}
                revealed={revealed}
                onToggle={(key) => toggleOption(q, key)}
              />
              <div className="mt-2 flex gap-2">
                {!revealed && (
                  <button
                    onClick={() => toggleReveal(q.id)}
                    className="flex-1 rounded-xl border border-brand py-2 text-sm font-medium text-brand"
                  >
                    显示答案
                  </button>
                )}
                {revealed && !showAnswer && (
                  <button
                    onClick={() => toggleReveal(q.id)}
                    className="flex-1 rounded-xl border border-slate-200 py-2 text-sm text-slate-500"
                  >
                    隐藏答案
                  </button>
                )}
                <button
                  onClick={() => markUnknown(q.id)}
                  className={`flex-1 rounded-xl border py-2 text-sm font-semibold ${
                    result === 'unknown'
                      ? 'border-rose-400 bg-rose-50 text-rose-600'
                      : 'border-rose-400 text-rose-600'
                  }`}
                >
                  ✗ 不会
                </button>
                <button
                  onClick={() => markKnow(q.id)}
                  className={`flex-1 rounded-xl py-2 text-sm font-semibold ${
                    result === 'know'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-brand text-white'
                  }`}
                >
                  ✓ 会了
                </button>
              </div>
            </div>
          )
        })}
        {visibleCount < questions.length && (
          <div ref={sentinelRef} className="py-4 text-center text-xs text-slate-400">
            ↓ 下滑加载更多（已显示 {visibleCount}/{questions.length}）
          </div>
        )}
        {visibleCount >= questions.length && (
          <div className="py-4 text-center text-xs text-slate-400">
            — 到底了，共 {questions.length} 题 —
          </div>
        )}
      </div>
    </div>
  )
}
