import { demoLeaderboard, demoStudent, lastWeekTopper } from '../../data/demo.js'

const medals = ['🥇', '🥈', '🥉']

function Leaderboard() {
  const rows = demoLeaderboard
  const topper = rows[0]

  return (
    <>
      <div className="page-header">
        <span className="page-icon">🏆</span>
        <h1 className="page-title">Leaderboard</h1>
      </div>
      <p className="page-sub">
        Top scorers of this week&apos;s quiz. Quiz is held every Sunday.
      </p>

      <div className="topper-banner" style={{ marginTop: '20px' }}>
        <span className="trophy">🥇</span>
        <div>
          <strong>{topper.name} is leading this week</strong>
          <span>
            Score: {topper.score}/{topper.total} · Time: {topper.time} min
          </span>
        </div>
      </div>

      <h2 className="section-title">This Week&apos;s Ranking</h2>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Rank</th>
              <th>Name</th>
              <th>Score</th>
              <th>Time (min)</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const isYou = row.name === demoStudent.name
              return (
                <tr key={row.name} className={isYou ? 'row-you' : ''}>
                  <td className="rank-cell">
                    {medals[index] || index + 1}
                  </td>
                  <td>
                    {row.name} {isYou && <span className="badge badge-grey">You</span>}
                  </td>
                  <td>
                    {row.score}/{row.total}
                  </td>
                  <td>{row.time}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div className="info-box">
        <h3>Last week&apos;s topper</h3>
        <p>
          🏆 {lastWeekTopper.name} scored {lastWeekTopper.score}/
          {lastWeekTopper.total} in the quiz of {lastWeekTopper.week}.
        </p>
      </div>
    </>
  )
}

export default Leaderboard