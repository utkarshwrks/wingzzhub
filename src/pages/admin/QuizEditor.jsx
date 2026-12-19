import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase.js'
import { courses } from '../../data/pages.js'
import { allLevels } from '../../lib/levels.js'
import { formatDateTime, toLocalInput } from '../../lib/dates.js'

const letters = ['A', 'B', 'C', 'D']

// Format:
// Q: Question text
// A) option
// B) option
// C) option
// D) option
// Answer: B
function parseQuestions(text) {
  const blocks = text
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean)

  const questions = []
  const errors = []

  blocks.forEach((block, index) => {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean)
    const options = []
    let question = ''
    let answer = null

    lines.forEach((line) => {
      const ans = line.match(/^answer\s*[:\-]\s*([A-Da-d])\b/i)
      const opt = line.match(/^([A-Da-d])[).:\-]\s*(.+)$/)

      if (ans) {
        answer = ans[1].toUpperCase().charCodeAt(0) - 65
      } else if (opt) {
        options[opt[1].toUpperCase().charCodeAt(0) - 65] = opt[2].trim()
      } else {
        const clean = line.replace(/^(?:q(?:uestion)?\s*\d*|\d+)\s*[:.)\-]\s*/i, '')
        question += (question ? ' ' : '') + clean
      }
    })

    const complete = [0, 1, 2, 3].every((i) => options[i])

    if (!question || !complete || answer === null) {
      errors.push(index + 1)
    } else {
      questions.push({
        question,
        options: [options[0], options[1], options[2], options[3]],
        correct_index: answer,
      })
    }
  })

  return { questions, errors }
}

function Editor({ quizId }) {
  const navigate = useNavigate()
  const [tick, setTick] = useState(0)
  const [state, setState] = useState({
    key: null,
    quiz: null,
    questions: [],
    attempts: [],
    names: {},
    error: null,
  })
  const [form, setForm] = useState(null)
  const [q, setQ] = useState({ question: '', options: ['', '', '', ''], correct: 0 })
  const [bulk, setBulk] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const key = `${quizId}|${tick}`

  useEffect(() => {
    let active = true

    Promise.all([
      supabase.from('quizzes').select('*').eq('id', quizId).maybeSingle(),
      supabase.from('quiz_questions').select('*').eq('quiz_id', quizId).order('position').order('id'),
      supabase.from('quiz_attempts').select('*').eq('quiz_id', quizId).not('submitted_at', 'is', null),
      supabase.from('students').select('id, full_name'),
    ]).then(([quiz, qs, at, st]) => {
      if (!active) return

      const names = Object.fromEntries((st.data ?? []).map((s) => [s.id, s.full_name]))

      setState({
        key,
        quiz: quiz.data ?? null,
        questions: qs.data ?? [],
        attempts: at.data ?? [],
        names,
        error: quiz.error?.message ?? qs.error?.message ?? at.error?.message ?? null,
      })

      if (quiz.data) {
        setForm({
          title: quiz.data.title,
          course: quiz.data.course,
          level: quiz.data.level,
          starts_at: toLocalInput(quiz.data.starts_at),
          ends_at: toLocalInput(quiz.data.ends_at),
          duration_minutes: String(quiz.data.duration_minutes),
          published: quiz.data.published,
        })
      }
    })

    return () => {
      active = false
    }
  }, [key, quizId])

  const loading = state.key !== key
  const reload = () => setTick((t) => t + 1)
  const ok = (text) => setMsg({ type: 'ok', text })
  const fail = (text) => setMsg({ type: 'err', text })

  if (loading || !form) {
    return state.error ? (
      <div className="empty-box">Could not load: {state.error}</div>
    ) : (
      <p className="page-sub">Loading...</p>
    )
  }

  if (!state.quiz) {
    return (
      <>
        <h1 className="page-title">Quiz not found</h1>
        <p className="page-sub">
          <Link to="/admin/quizzes">Back to Quizzes</Link>
        </p>
      </>
    )
  }

  const maxPosition = state.questions.reduce((m, item) => Math.max(m, item.position), 0)

  const saveDetails = async (e) => {
    e.preventDefault()
    setMsg(null)

    const start = new Date(form.starts_at)
    const end = new Date(form.ends_at)
    const minutes = Number(form.duration_minutes)

    if (!form.title.trim()) return fail('Please enter a quiz title.')
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return fail('Please choose the start and end time.')
    }
    if (end <= start) return fail('The end time must be after the start time.')
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 180) {
      return fail('Duration must be between 1 and 180 minutes.')
    }
    if (form.published && state.questions.length === 0) {
      return fail('Add at least one question before publishing.')
    }

    setBusy(true)
    const { error } = await supabase
      .from('quizzes')
      .update({
        title: form.title.trim(),
        course: form.course,
        level: form.level,
        starts_at: start.toISOString(),
        ends_at: end.toISOString(),
        duration_minutes: minutes,
        published: form.published,
      })
      .eq('id', quizId)
    setBusy(false)

    if (error) return fail('Could not save: ' + error.message)
    ok('Quiz details saved.')
    reload()
  }

  const addQuestion = async (e) => {
    e.preventDefault()
    setMsg(null)

    if (!q.question.trim()) return fail('Please write the question.')
    if (q.options.some((o) => !o.trim())) return fail('Please fill in all four options.')

    setBusy(true)
    const { error } = await supabase.from('quiz_questions').insert({
      quiz_id: Number(quizId),
      position: maxPosition + 1,
      question: q.question.trim(),
      options: q.options.map((o) => o.trim()),
      correct_index: q.correct,
    })
    setBusy(false)

    if (error) return fail('Could not add the question: ' + error.message)
    setQ({ question: '', options: ['', '', '', ''], correct: 0 })
    ok('Question added.')
    reload()
  }

  const importBulk = async () => {
    setMsg(null)

    const { questions, errors } = parseQuestions(bulk)

    if (errors.length > 0) {
      return fail(
        'These question blocks are not in the correct format: ' +
          errors.join(', ') +
          '. Each block needs a question, options A to D and an Answer line.'
      )
    }
    if (questions.length === 0) return fail('Nothing to import. Paste your questions first.')

    setBusy(true)
    const { error } = await supabase.from('quiz_questions').insert(
      questions.map((item, i) => ({
        quiz_id: Number(quizId),
        position: maxPosition + 1 + i,
        ...item,
      }))
    )
    setBusy(false)

    if (error) return fail('Could not import: ' + error.message)
    setBulk('')
    ok(questions.length + ' question(s) imported.')
    reload()
  }

  const deleteQuestion = async (item) => {
    if (!window.confirm('Delete this question?')) return

    setMsg(null)
    const { error } = await supabase.from('quiz_questions').delete().eq('id', item.id)

    if (error) return fail('Could not delete: ' + error.message)
    reload()
  }

  const deleteQuiz = async () => {
    const go = window.confirm(
      'Delete this quiz with all its questions and results? This cannot be undone.'
    )
    if (!go) return

    const { error } = await supabase.from('quizzes').delete().eq('id', quizId)

    if (error) return fail('Could not delete the quiz: ' + error.message)
    navigate('/admin/quizzes')
  }

  const ranked = [...state.attempts].sort(
    (a, b) => b.score - a.score || a.time_seconds - b.time_seconds
  )

  return (
    <>
      <div className="breadcrumb">
        <Link to="/admin">Admin</Link> / <Link to="/admin/quizzes">Quizzes</Link> /{' '}
        {state.quiz.title}
      </div>

      <div className="page-header">
        <span className="page-icon">🧠</span>
        <h1 className="page-title">{state.quiz.title}</h1>
        <span className={state.quiz.published ? 'badge badge-green' : 'badge badge-grey'}>
          {state.quiz.published ? 'Published' : 'Draft'}
        </span>
      </div>

      {msg && (
        <div className={msg.type === 'ok' ? 'alert alert-ok' : 'alert alert-err'}>{msg.text}</div>
      )}

      <h2 className="section-title">Quiz details</h2>
      <form className="form-card" onSubmit={saveDetails}>
        <div className="form-grid">
          <div className="form-group">
            <label className="form-label">Title</label>
            <input
              className="form-input"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Course</label>
            <select
              className="form-input"
              value={form.course}
              onChange={(e) => setForm({ ...form, course: e.target.value })}
            >
              {courses.map((c) => (
                <option key={c.id} value={c.id}>{c.title}</option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label className="form-label">Level</label>
            <select
              className="form-input"
              value={form.level}
              onChange={(e) => setForm({ ...form, level: e.target.value })}
            >
              {allLevels.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label className="form-label">Opens at</label>
            <input
              className="form-input"
              type="datetime-local"
              value={form.starts_at}
              onChange={(e) => setForm({ ...form, starts_at: e.target.value })}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Closes at</label>
            <input
              className="form-input"
              type="datetime-local"
              value={form.ends_at}
              onChange={(e) => setForm({ ...form, ends_at: e.target.value })}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Time per student (minutes)</label>
            <input
              className="form-input"
              type="number"
              min="1"
              max="180"
              value={form.duration_minutes}
              onChange={(e) => setForm({ ...form, duration_minutes: e.target.value })}
            />
          </div>
        </div>

        <label style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '14px' }}>
          <input
            type="checkbox"
            style={{ width: '18px', height: '18px' }}
            checked={form.published}
            onChange={(e) => setForm({ ...form, published: e.target.checked })}
          />
          <span>
            <strong>Published</strong> (students can see and take this quiz)
          </span>
        </label>

        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Saving...' : 'Save details'}
          </button>
          <button className="btn btn-danger" type="button" onClick={deleteQuiz}>
            Delete quiz
          </button>
        </div>
      </form>

      <h2 className="section-title">Questions ({state.questions.length})</h2>

      {state.questions.length === 0 ? (
        <div className="empty-box">No questions yet. Add them below.</div>
      ) : (
        <div style={{ display: 'grid', gap: '10px' }}>
          {state.questions.map((item, index) => (
            <div className="form-card" key={item.id} style={{ marginBottom: 0 }}>
              <strong>
                {index + 1}. {item.question}
              </strong>
              <ul style={{ margin: '8px 0 8px 20px' }}>
                {item.options.map((option, i) => (
                  <li key={i} style={i === item.correct_index ? { fontWeight: 700 } : undefined}>
                    {letters[i]}) {option} {i === item.correct_index && '✓'}
                  </li>
                ))}
              </ul>
              <button className="btn btn-outline btn-small" onClick={() => deleteQuestion(item)}>
                Delete
              </button>
            </div>
          ))}
        </div>
      )}

      <h2 className="section-title">Add one question</h2>
      <form className="form-card" onSubmit={addQuestion}>
        <div className="form-group">
          <label className="form-label">Question</label>
          <input
            className="form-input"
            value={q.question}
            onChange={(e) => setQ({ ...q, question: e.target.value })}
          />
        </div>

        {q.options.map((option, i) => (
          <div className="form-group" key={i}>
            <label className="form-label">Option {letters[i]}</label>
            <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
              <input
                className="form-input"
                value={option}
                onChange={(e) => {
                  const options = [...q.options]
                  options[i] = e.target.value
                  setQ({ ...q, options })
                }}
              />
              <label style={{ whiteSpace: 'nowrap' }}>
                <input
                  type="radio"
                  name="correct"
                  checked={q.correct === i}
                  onChange={() => setQ({ ...q, correct: i })}
                />{' '}
                Correct
              </label>
            </div>
          </div>
        ))}

        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            Add question
          </button>
        </div>
      </form>

      <h2 className="section-title">Paste many questions at once</h2>
      <div className="form-card">
        <p className="form-hint" style={{ marginBottom: '8px' }}>
          Use this format, with a blank line between questions:
        </p>
        <pre
          style={{
            background: 'var(--bg)',
            padding: '12px',
            borderRadius: '10px',
            fontFamily: 'inherit',
            marginBottom: '12px',
          }}
        >{`Q: Choose the correct sentence.
A) She go to school.
B) She goes to school.
C) She going to school.
D) She gone to school.
Answer: B

Q: He is good ___ maths.
A) at
B) on
C) in
D) with
Answer: A`}</pre>
        <textarea
          className="form-input"
          style={{ minHeight: '200px' }}
          value={bulk}
          onChange={(e) => setBulk(e.target.value)}
          placeholder="Paste your questions here"
        />
        <div className="form-actions">
          <button className="btn btn-primary" onClick={importBulk} disabled={busy}>
            Import questions
          </button>
        </div>
      </div>

      <h2 className="section-title">Results ({ranked.length} submitted)</h2>
      {ranked.length === 0 ? (
        <div className="empty-box">Nobody has submitted this quiz yet.</div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Rank</th>
                <th>Student</th>
                <th>Score</th>
                <th>Time (min:sec)</th>
                <th>Submitted</th>
              </tr>
            </thead>
            <tbody>
              {ranked.map((a, i) => (
                <tr key={a.id}>
                  <td className="rank-cell">{i + 1}</td>
                  <td>{state.names[a.student_id] ?? 'Unknown'}</td>
                  <td>{a.score}/{a.total}</td>
                  <td>
                    {Math.floor(a.time_seconds / 60)}:{String(a.time_seconds % 60).padStart(2, '0')}
                  </td>
                  <td>{formatDateTime(a.submitted_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

function QuizEditor() {
  const { id } = useParams()
  return <Editor key={id} quizId={id} />
}

export default QuizEditor