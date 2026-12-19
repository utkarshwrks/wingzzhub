import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase.js'
import { useAuth } from '../../context/AuthContext.jsx'
import { courses } from '../../data/pages.js'
import { formatDateTime } from '../../lib/dates.js'

const courseTitle = (id) => courses.find((c) => c.id === id)?.title ?? id

function statusOf(quiz, attempt, now) {
  if (attempt?.submitted_at) return 'done'

  if (attempt) {
    const deadline = new Date(attempt.started_at).getTime() + quiz.duration_minutes * 60000
    return now < deadline ? 'resume' : 'timeover'
  }

  if (now < new Date(quiz.starts_at).getTime()) return 'upcoming'
  if (now > new Date(quiz.ends_at).getTime()) return 'closed'
  return 'live'
}

const statusBadge = {
  live: { label: 'Live now', className: 'badge badge-green' },
  resume: { label: 'In progress', className: 'badge badge-yellow' },
  upcoming: { label: 'Upcoming', className: 'badge badge-grey' },
  closed: { label: 'Closed', className: 'badge badge-grey' },
  timeover: { label: 'Time over', className: 'badge badge-red' },
  done: { label: 'Submitted', className: 'badge badge-green' },
}

function Quiz() {
  const { session } = useAuth()
  const userId = session?.user?.id ?? null

  const [tick, setTick] = useState(0)
  const [data, setData] = useState({ key: null, quizzes: [], attempts: {}, now: 0, error: null })
  const [stage, setStage] = useState('list')
  const [run, setRun] = useState(null)
  const [current, setCurrent] = useState(0)
  const [answers, setAnswers] = useState({})
  const [secondsLeft, setSecondsLeft] = useState(0)
  const [result, setResult] = useState(null)
  const [notice, setNotice] = useState(null)
  const [busy, setBusy] = useState(false)

  const deadlineRef = useRef(0)
  const answersRef = useRef({})
  const runRef = useRef(null)
  const submittingRef = useRef(false)

  const key = `${userId}|${tick}`

  useEffect(() => {
    if (!userId) return

    let active = true

    Promise.all([
      supabase.from('quizzes').select('*').eq('published', true).order('starts_at', { ascending: false }),
      supabase.from('quiz_attempts').select('quiz_id, started_at, submitted_at, score, total').eq('student_id', userId),
    ]).then(([q, a]) => {
      if (!active) return

      const attempts = Object.fromEntries((a.data ?? []).map((row) => [row.quiz_id, row]))

      setData({
        key,
        quizzes: q.data ?? [],
        attempts,
        now: Date.now(),
        error: q.error?.message ?? a.error?.message ?? null,
      })
    })

    return () => {
      active = false
    }
  }, [key, userId])

  const loading = data.key !== key

  const finish = useCallback(async () => {
    if (submittingRef.current || !runRef.current) return

    submittingRef.current = true
    setBusy(true)

    const { data: res, error } = await supabase.rpc('submit_quiz', {
      p_quiz_id: runRef.current.quiz.id,
      p_answers: answersRef.current,
    })

    setBusy(false)

    if (error) {
      setNotice(error.message)
      submittingRef.current = false
      return
    }

    setResult(res)
    setStage('done')
    setTick((t) => t + 1)
  }, [])

  // Countdown timer
  useEffect(() => {
    if (stage !== 'running') return

    const timer = setInterval(() => {
      const left = Math.max(0, Math.round((deadlineRef.current - Date.now()) / 1000))
      setSecondsLeft(left)

      if (left === 0) {
        clearInterval(timer)
        finish()
      }
    }, 1000)

    return () => clearInterval(timer)
  }, [stage, finish])

  // Warn before leaving the page during the quiz
  useEffect(() => {
    if (stage !== 'running') return

    const warn = (e) => {
      e.preventDefault()
      e.returnValue = ''
    }

    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [stage])

  const startQuiz = async (quiz) => {
    setNotice(null)
    setBusy(true)

    const { data: payload, error } = await supabase.rpc('start_quiz', { p_quiz_id: quiz.id })

    setBusy(false)

    if (error) {
      setNotice(error.message)
      setTick((t) => t + 1)
      return
    }

    runRef.current = { quiz, questions: payload.questions }
    answersRef.current = {}
    submittingRef.current = false
    deadlineRef.current = Date.now() + payload.remaining_seconds * 1000

    setRun(runRef.current)
    setAnswers({})
    setCurrent(0)
    setSecondsLeft(payload.remaining_seconds)
    setStage('running')
  }

  const choose = (questionId, optionIndex) => {
    answersRef.current = { ...answersRef.current, [questionId]: optionIndex }
    setAnswers(answersRef.current)
  }

  const backToList = () => {
    setStage('list')
    setRun(null)
    setResult(null)
    setNotice(null)
  }

  const mmss = (total) =>
    String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0')

  return (
    <>
      <div className="page-header">
        <span className="page-icon">📝</span>
        <h1 className="page-title">Weekly Quiz</h1>
      </div>
      <p className="page-sub">
        Take the quiz, score high and see your name on the leaderboard.
      </p>

      {notice && <div className="alert alert-err">{notice}</div>}

      {stage === 'list' && (
        <>
          <div className="info-box">
            <h3>Quiz rules</h3>
            <p>
              Each student gets only one attempt. The timer starts as soon as you
              press Start and cannot be paused. In case of a tie, the faster
              student ranks higher. The leaderboard opens after the quiz closes.
            </p>
          </div>

          <h2 className="section-title">Your quizzes</h2>

          {loading && <div className="empty-box">Loading...</div>}
          {!loading && data.error && <div className="empty-box">Could not load: {data.error}</div>}
          {!loading && !data.error && data.quizzes.length === 0 && (
            <div className="empty-box">No quiz has been scheduled for your courses yet.</div>
          )}

          {!loading && !data.error && data.quizzes.length > 0 && (
            <div style={{ display: 'grid', gap: '12px' }}>
              {data.quizzes.map((quiz) => {
                const attempt = data.attempts[quiz.id]
                const status = statusOf(quiz, attempt, data.now)
                const badge = statusBadge[status]

                return (
                  <div className="form-card" key={quiz.id} style={{ marginBottom: 0 }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
                      <strong style={{ fontSize: '1.05rem' }}>{quiz.title}</strong>
                      <span className="badge badge-grey">
                        {courseTitle(quiz.course)} · {quiz.level}
                      </span>
                      <span className={badge.className}>{badge.label}</span>
                    </div>

                    <p className="page-sub" style={{ margin: '8px 0' }}>
                      Open from {formatDateTime(quiz.starts_at)} to {formatDateTime(quiz.ends_at)} ·{' '}
                      {quiz.duration_minutes} minutes
                    </p>

                    {status === 'done' && (
                      <p>
                        Your score: <strong>{attempt.score}/{attempt.total}</strong>.{' '}
                        <Link to="/leaderboard">See leaderboard</Link>
                      </p>
                    )}

                    {(status === 'live' || status === 'resume') && (
                      <button
                        className="btn btn-primary"
                        disabled={busy}
                        onClick={() => startQuiz(quiz)}
                      >
                        {status === 'resume' ? 'Continue quiz' : 'Start quiz'}
                      </button>
                    )}

                    {status === 'timeover' && (
                      <p className="page-sub">
                        Your time for this quiz is over and it was not submitted.
                      </p>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      {stage === 'running' && run && (
        <div className="quiz-card" style={{ marginTop: '20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
            <div className="quiz-progress">
              Question {current + 1} of {run.questions.length}
            </div>
            <div className={secondsLeft <= 60 ? 'timer low' : 'timer'}>⏱ {mmss(secondsLeft)}</div>
          </div>

          <div className="quiz-question">{run.questions[current].question}</div>

          {run.questions[current].options.map((option, i) => (
            <button
              key={i}
              className={
                answers[run.questions[current].id] === i
                  ? 'quiz-option selected'
                  : 'quiz-option'
              }
              onClick={() => choose(run.questions[current].id, i)}
            >
              {option}
            </button>
          ))}

          <div className="quiz-actions">
            <button
              className="btn btn-outline"
              disabled={current === 0}
              onClick={() => setCurrent(current - 1)}
            >
              Previous
            </button>

            {current < run.questions.length - 1 ? (
              <button className="btn btn-primary" onClick={() => setCurrent(current + 1)}>
                Next
              </button>
            ) : (
              <button
                className="btn btn-primary"
                disabled={busy}
                onClick={() => {
                  if (window.confirm('Submit your quiz? You cannot change your answers after this.')) {
                    finish()
                  }
                }}
              >
                {busy ? 'Submitting...' : 'Submit quiz'}
              </button>
            )}
          </div>
        </div>
      )}

      {stage === 'done' && result && (
        <div className="quiz-card" style={{ marginTop: '20px' }}>
          <div className="quiz-result">
            <div style={{ fontSize: '2.5rem' }}>🎉</div>
            <h2>Quiz submitted!</h2>
            <div className="quiz-score">
              {result.score} / {result.total}
            </div>
            <p className="page-sub">
              Your score is saved. The leaderboard opens after the quiz closes.
            </p>
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', marginTop: '18px', flexWrap: 'wrap' }}>
              <Link to="/leaderboard">
                <button className="btn btn-primary">View Leaderboard</button>
              </Link>
              <button className="btn btn-outline" onClick={backToList}>
                Back to quizzes
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

export default Quiz