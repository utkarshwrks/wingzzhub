import { useState } from 'react'
import { Link } from 'react-router-dom'
import { demoQuiz } from '../../data/demo.js'

function Quiz() {
  const quiz = demoQuiz
  const total = quiz.questions.length

  const [stage, setStage] = useState('intro')
  const [current, setCurrent] = useState(0)
  const [answers, setAnswers] = useState(Array(total).fill(null))

  const startQuiz = () => {
    setAnswers(Array(total).fill(null))
    setCurrent(0)
    setStage('running')
  }

  const chooseOption = (index) => {
    const updated = [...answers]
    updated[current] = index
    setAnswers(updated)
  }

  const score = answers.filter(
    (answer, i) => answer === quiz.questions[i].answer
  ).length

  const question = quiz.questions[current]
  const isLast = current === total - 1

  return (
    <>
      <div className="page-header">
        <span className="page-icon">📝</span>
        <h1 className="page-title">Weekly Quiz</h1>
      </div>
      <p className="page-sub">
        Take the quiz, score high and see your name on the leaderboard.
      </p>

      <div className="quiz-card" style={{ marginTop: '20px' }}>
        {stage === 'intro' && (
          <>
            <h2>{quiz.title}</h2>
            <div className="quiz-meta">
              <span className="quiz-meta-item">📅 {quiz.day}</span>
              <span className="quiz-meta-item">🕕 {quiz.time}</span>
              <span className="quiz-meta-item">❓ {total} questions</span>
            </div>
            <ul className="quiz-rules">
              <li>Each student gets only one attempt.</li>
              <li>Do not close the page during the quiz.</li>
              <li>In case of a tie, the student who finished faster ranks higher.</li>
              <li>This weeks topper will be shown to everyone on the leaderboard.</li>
            </ul>
            <button className="btn btn-primary" onClick={startQuiz}>
              Start Quiz
            </button>
          </>
        )}

        {stage === 'running' && (
          <>
            <div className="quiz-progress">
              Question {current + 1} of {total}
            </div>
            <div className="quiz-question">{question.q}</div>

            {question.options.map((option, i) => (
              <button
                key={option}
                className={
                  answers[current] === i
                    ? 'quiz-option selected'
                    : 'quiz-option'
                }
                onClick={() => chooseOption(i)}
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

              {!isLast ? (
                <button
                  className="btn btn-primary"
                  onClick={() => setCurrent(current + 1)}
                >
                  Next
                </button>
              ) : (
                <button
                  className="btn btn-primary"
                  onClick={() => setStage('done')}
                >
                  Submit Quiz
                </button>
              )}
            </div>
          </>
        )}

        {stage === 'done' && (
          <div className="quiz-result">
            <div style={{ fontSize: '2.5rem' }}>🎉</div>
            <h2>Quiz submitted!</h2>
            <div className="quiz-score">
              {score} / {total}
            </div>
            <p className="page-sub">
              Your score is saved. Check where you stand this week.
            </p>
            <div
              style={{
                display: 'flex',
                gap: '10px',
                justifyContent: 'center',
                marginTop: '18px',
                flexWrap: 'wrap',
              }}
            >
              <Link to="/leaderboard">
                <button className="btn btn-primary">View Leaderboard</button>
              </Link>
              <button className="btn btn-outline" onClick={startQuiz}>
                Try demo again
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  )
}

export default Quiz