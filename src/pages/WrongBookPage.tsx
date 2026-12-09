import { useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import * as XLSX from 'xlsx'
import { listWrongsByBank, graduateWrong, recordWrong } from '../store/wrong'
import { getQuestionsByIds } from '../store/questions'
import { db } from '../store/db'
import { QTYPE_LABEL, type Question, type Wrong } from '../types'
import QuestionCard from '../components/QuestionCard'
import ProgressBar from '../components/ProgressBar'

/** 每个题库记住「上次看到哪条错题」（存 questionId，避免列表变动导致错位） */
const wrongPosKey = (bankId: string) => `beiti:wrong-pos:${bankId}`

type Mode = 'view' | 'practice' | 'done'
interface WrongItem {
  wrong: Wrong
  q: Question
}

export default function WrongBookPage() {
  const { bankId = '' } = useParams()
  const navigate = useNavigate()

  const [mode, setMode] = useState<Mode>('view')
  const [idx, setIdx] = useState(0)
  // 浏览模式是否直接显示答案（默认开，保持原习惯；可关掉自己先回忆）
  const [viewReveal, setViewReveal] = useState(true)
  // 「显示答案/对答案」只对当前这一题临时生效，切题自动复位，不污染全局开关
  const [singleRevealed, setSingleRevealed] = useState(false)
  // 练习用：开始时对列表拍快照，避免练习中 recordWrong/毕业导致列表变动打断流程
  const [practiceItems, setPracticeItems] = useState<WrongItem[]>([])
  const [pIdx, setPIdx] = useState(0)
  const [selected, setSelected] = useState<string[]>([])
  const [submitted, setSubmitted] = useState(false)
  const [stats, setStats] = useState({ done: 0, right: 0, wrong: 0 })
  // Excel 导出：下载链接 + 状态反馈
  const [exportUrl, setExportUrl] = useState<string>('')
  const [exportName, setExportName] = useState<string>('')
  const [exportMsg, setExportMsg] = useState<string>('')

  const wrongs = useLiveQuery(() => listWrongsByBank(bankId), [bankId])
  const questions = useLiveQuery(
    () => (wrongs ? getQuestionsByIds(wrongs.map((w) => w.questionId)) : Promise.resolve([])),
    [wrongs]
  )
  const bank = useLiveQuery(() => db.banks.get(bankId), [bankId])

  // 按题目原始题号排序：删除/新增错题不会让后面的题错位，序号也稳定
  const items = useMemo<WrongItem[]>(() => {
    if (!wrongs || !questions) return []
    const qMap = new Map(questions.map((q) => [q.id, q]))
    return wrongs
      .filter((w) => qMap.has(w.questionId))
      .map((w) => ({ wrong: w, q: qMap.get(w.questionId)! }))
      .sort((a, b) => a.q.orderNo - b.q.orderNo)
  }, [wrongs, questions])

  // 恢复上次浏览位置（只恢复一次，避免每次错题本变化都把用户拉回旧位置）
  const restoredRef = useRef(false)
  useEffect(() => {
    restoredRef.current = false
  }, [bankId])
  useEffect(() => {
    if (restoredRef.current || items.length === 0) return
    restoredRef.current = true
    const savedId = localStorage.getItem(wrongPosKey(bankId))
    if (savedId) {
      const i = items.findIndex((it) => it.q.id === savedId)
      if (i >= 0) setIdx(i)
    }
  }, [bankId, items])

  const safeIdx = Math.min(Math.max(idx, 0), Math.max(items.length - 1, 0))
  const current = items[safeIdx]

  // 切到任意另一题（下一题/下拉跳题/移出错题本后自动换位）时复位「本题临时显示」
  // 只认题目 id 变化：对当前题点「显示答案」不改 id，不会误触发
  useEffect(() => {
    setSingleRevealed(false)
  }, [current?.q.id])

  const go = (i: number) => {
    const target = Math.max(0, Math.min(i, items.length - 1))
    setIdx(target)
    const it = items[target]
    if (it) localStorage.setItem(wrongPosKey(bankId), it.q.id)
  }

  const onGraduate = async (id: string) => {
    if (!window.confirm('确定已经掌握，把这题移出错题本吗？')) return
    await graduateWrong(id)
    // 排序稳定，删掉当前项后 safeIdx 自动指向下一题
  }

  // ---------- 导出 Excel ----------
  // 用 XLSX.write(type:'array') 生成 ArrayBuffer + Blob 下载，兼容手机浏览器；
  // 不依赖 XLSX.writeFile（在 iOS/微信/QQ 内置浏览器常静默失败）。
  const onExport = () => {
    setExportMsg('')
    if (!items.length) {
      setExportMsg('当前没有错题可导出')
      return
    }
    try {
      const rows = items.map((it, i) => {
        const o = it.q.options
        return {
          序号: i + 1,
          题型: QTYPE_LABEL[it.q.type],
          题干: it.q.stem,
          选项A: o.A || '',
          选项B: o.B || '',
          选项C: o.C || '',
          选项D: o.D || '',
          选项E: o.E || '',
          你的答案: it.wrong.lastChoice
            ? it.wrong.lastChoice.split(',').filter(Boolean).join('、')
            : '未答',
          正确答案: it.q.answer.join('、'),
          错误次数: it.wrong.wrongCount,
          最近错误: new Date(it.wrong.lastWrongAt).toLocaleString('zh-CN'),
          解析: it.q.explanation || ''
        }
      })
      const ws = XLSX.utils.json_to_sheet(rows)
      ws['!cols'] = [
        { wch: 6 },
        { wch: 8 },
        { wch: 50 },
        { wch: 22 },
        { wch: 22 },
        { wch: 22 },
        { wch: 22 },
        { wch: 12 },
        { wch: 14 },
        { wch: 14 },
        { wch: 10 },
        { wch: 20 },
        { wch: 50 }
      ]
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, ws, '错题本')
      const data = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer
      const blob = new Blob([data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      })
      // 旧链接释放
      if (exportUrl) URL.revokeObjectURL(exportUrl)
      const url = URL.createObjectURL(blob)
      const d = new Date()
      const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(
        d.getDate()
      ).padStart(2, '0')}`
      const name = (bank?.name || bankId.slice(0, 6)).replace(/[\\/:*?"<>|]/g, '_')
      const fileName = `错题本_${name}_${stamp}.xlsx`
      setExportUrl(url)
      setExportName(fileName)
      // 主动触发下载
      const a = document.createElement('a')
      a.href = url
      a.download = fileName
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      setExportMsg(`已生成 ${items.length} 条错题的 Excel`)
    } catch (e) {
      setExportMsg('导出失败：' + (e as Error).message)
    }
  }

  // ---------- 遮盖练习 ----------
  const startPractice = () => {
    if (!items.length) return
    setPracticeItems(items.slice())
    setPIdx(0)
    setSelected([])
    setSubmitted(false)
    setStats({ done: 0, right: 0, wrong: 0 })
    setMode('practice')
  }

  const pItem = practiceItems[pIdx]
  const pQ = pItem?.q

  const toggle = (key: string) => {
    if (submitted || !pQ) return
    setSelected((prev) => {
      if (pQ.type === 'multiple') {
        return prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
      }
      return [key]
    })
  }

  const sameSet = (a: string[], b: string[]) => {
    if (a.length !== b.length) return false
    const x = [...a].sort()
    const y = [...b].sort()
    return x.every((v, i) => v === y[i])
  }

  const submitPractice = async () => {
    if (!pItem) return
    const correct = sameSet(selected, pItem.q.answer)
    setSubmitted(true)
    setStats((prev) => ({
      done: prev.done + 1,
      right: prev.right + (correct ? 1 : 0),
      wrong: prev.wrong + (correct ? 0 : 1)
    }))
    // 未答或答错：累加错误次数，仍留在错题本
    if (!correct) await recordWrong(pItem.q.id, bankId, selected.join(','))
  }

  const nextPractice = () => {
    if (pIdx + 1 >= practiceItems.length) {
      setMode('done')
      return
    }
    setPIdx(pIdx + 1)
    setSelected([])
    setSubmitted(false)
  }

  const practiceGraduate = async () => {
    if (pItem) await graduateWrong(pItem.q.id)
    nextPractice()
  }

  // ---------- 练习结果页 ----------
  if (mode === 'done') {
    const rate = stats.done > 0 ? Math.round((stats.right / stats.done) * 100) : 0
    return (
      <div className="safe-top flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
        <span className="text-5xl">🎯</span>
        <h1 className="text-xl font-semibold text-slate-800">练习完成</h1>
        <p className="text-slate-600">
          共练 {stats.done} 题 · 答对 <span className="font-semibold text-emerald-600">{stats.right}</span> · 答错{' '}
          <span className="font-semibold text-rose-600">{stats.wrong}</span>
        </p>
        <p className="text-3xl font-bold text-brand">掌握率 {rate}%</p>
        <p className="text-xs text-slate-400">答对的题可点「已掌握」移出错题本，剩余题下次继续练</p>
        <button
          onClick={() => setMode('view')}
          className="mt-2 rounded-xl bg-brand px-8 py-3 font-semibold text-white"
        >
          回到错题本
        </button>
      </div>
    )
  }

  // ---------- 练习页 ----------
  if (mode === 'practice') {
    if (!pQ) {
      return (
        <div className="safe-top p-4 text-center text-slate-400">
          练习已结束
          <button onClick={() => setMode('view')} className="ml-3 text-brand">
            返回错题本
          </button>
        </div>
      )
    }
    const correct = sameSet(selected, pQ.answer)
    return (
      <div className="safe-top flex h-full flex-col bg-slate-100">
        <div className="flex items-center gap-2 px-4 pt-3">
          <button onClick={() => setMode('view')} className="text-brand">
            ‹ 退出练习
          </button>
          <span className="text-sm text-slate-400">
            练习 {pIdx + 1} / {practiceItems.length}
          </span>
          <span className="ml-auto text-sm font-medium text-emerald-600">已答对 {stats.right}</span>
        </div>
        <div className="px-4 pt-2">
          <ProgressBar value={pIdx} total={practiceItems.length} label="练习进度" />
        </div>
        <div className="flex-1 overflow-y-auto p-4">
          <QuestionCard
            question={pQ}
            selected={selected}
            revealed={submitted}
            onToggle={toggle}
            userAnswer={submitted ? selected : undefined}
          />
          {!submitted ? (
            <>
              <button
                onClick={submitPractice}
                className="mt-4 w-full rounded-xl bg-brand py-3 font-semibold text-white"
              >
                提交答案
              </button>
              <p className="mt-2 text-center text-xs text-slate-400">未作答直接提交视为答错，仍留在错题本</p>
            </>
          ) : (
            <div className="mt-4 space-y-3">
              <div
                className={`rounded-xl py-3 text-center font-semibold ${
                  correct ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'
                }`}
              >
                {correct ? '✓ 答对了' : `✗ 答错了（正确答案 ${pQ.answer.join('、')}）`}
              </div>
              {correct && (
                <button
                  onClick={practiceGraduate}
                  className="w-full rounded-xl border border-emerald-500 py-3 font-semibold text-emerald-700"
                >
                  ✓ 已掌握，移出错题本
                </button>
              )}
              <button
                onClick={nextPractice}
                className="w-full rounded-xl bg-slate-800 py-3 font-semibold text-white"
              >
                {pIdx + 1 >= practiceItems.length ? '查看练习结果' : '下一题 ›'}
              </button>
            </div>
          )}
        </div>
      </div>
    )
  }

  // ---------- 浏览模式 ----------
  if (!wrongs) return <div className="safe-top p-4 text-center text-slate-400">加载中…</div>

  return (
    <div className="safe-top flex h-full flex-col bg-slate-100">
      <div className="flex items-center gap-2 px-4 pt-3">
        <button onClick={() => navigate(-1)} className="text-brand">
          ‹ 返回
        </button>
        <h1 className="text-base font-semibold text-slate-800">错题本</h1>
        <button
          onClick={() => {
            setViewReveal((v) => !v)
            setSingleRevealed(false)
          }}
          className={`ml-auto rounded-full px-3 py-1 text-xs font-medium ${
            viewReveal ? 'bg-brand/10 text-brand' : 'bg-slate-200 text-slate-500'
          }`}
        >
          {viewReveal ? '👁 显示答案：开' : '🙈 显示答案：关'}
        </button>
        <span className="text-sm text-slate-500">
          第 <b className="text-brand">{safeIdx + 1}</b> / {items.length} 题
        </span>
      </div>

      {items.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-slate-400">
          <span className="text-4xl">🎉</span>
          <p>暂无错题</p>
        </div>
      ) : (
        <>
          <div className="px-4 pt-2">
            <ProgressBar
              value={safeIdx + 1}
              total={items.length}
              label={`浏览进度 · 还剩 ${items.length - safeIdx - 1} 题`}
            />
          </div>
          <div className="flex items-center gap-2 px-4 pt-3">
            <select
              value={safeIdx}
              onChange={(e) => go(Number(e.target.value))}
              className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm text-slate-600"
            >
              {items.map((it, i) => (
                <option key={it.q.id} value={i}>
                  {i + 1}. {it.q.stem.slice(0, 14)}
                  {it.q.stem.length > 14 ? '…' : ''}
                </option>
              ))}
            </select>
            <button
              onClick={startPractice}
              className="shrink-0 rounded-lg bg-brand px-3 py-2 text-sm font-medium text-white"
            >
              🎯 练习
            </button>
            <button
              onClick={onExport}
              className="shrink-0 rounded-lg border border-brand px-3 py-2 text-sm font-medium text-brand"
            >
              ⬇ Excel
            </button>
          </div>
          {exportMsg && (
            <div className="mx-4 mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500">
              {exportMsg}
              {exportUrl && (
                <>
                  {' · '}
                  <a
                    href={exportUrl}
                    download={exportName}
                    className="font-medium text-brand underline underline-offset-2"
                  >
                    若未自动下载，点这里手动保存
                  </a>
                </>
              )}
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-4">
            {current && (
              <>
                <div className="mb-2 flex items-center gap-2 text-xs">
                  <span className="rounded bg-rose-50 px-2 py-0.5 text-rose-600">
                    错 {current.wrong.wrongCount} 次
                  </span>
                  <span className="text-slate-400">
                    {new Date(current.wrong.lastWrongAt).toLocaleDateString()}
                  </span>
                </div>
                <QuestionCard
                  question={current.q}
                  selected={[]}
                  revealed={viewReveal || singleRevealed}
                  onToggle={() => {}}
                  userAnswer={
                    (viewReveal || singleRevealed) && current.wrong.lastChoice
                      ? current.wrong.lastChoice.split(',').filter(Boolean)
                      : undefined
                  }
                />
                {!viewReveal && (
                  <button
                    onClick={() => setSingleRevealed((v) => !v)}
                    className="mt-4 w-full rounded-xl border border-brand py-3 font-medium text-brand"
                  >
                    {singleRevealed ? '🙈 隐藏答案' : '显示答案 / 对答案'}
                  </button>
                )}
                <button
                  onClick={() => onGraduate(current.q.id)}
                  className="mt-4 w-full rounded-xl border border-emerald-500 py-3 font-semibold text-emerald-700"
                >
                  ✓ 已掌握，移出错题本
                </button>
              </>
            )}
          </div>

          <div className="flex gap-3 border-t border-slate-200 bg-white p-3">
            <button
              onClick={() => go(safeIdx - 1)}
              disabled={safeIdx === 0}
              className="flex-1 rounded-xl border border-slate-200 py-3 text-slate-600 disabled:opacity-40"
            >
              ‹ 上一题
            </button>
            <button
              onClick={() => go(safeIdx + 1)}
              disabled={safeIdx === items.length - 1}
              className="flex-1 rounded-xl bg-slate-800 py-3 font-medium text-white disabled:opacity-40"
            >
              下一题 ›
            </button>
          </div>
        </>
      )}
    </div>
  )
}
