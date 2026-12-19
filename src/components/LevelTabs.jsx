import { allLevels } from '../lib/levels.js'

function LevelTabs({ levels = allLevels, active, onChange }) {
  return (
    <div className="level-tabs">
      {levels.map((level) => (
        <button
          key={level}
          className={active === level ? 'level-tab active' : 'level-tab'}
          onClick={() => onChange(level)}
        >
          {level}
        </button>
      ))}
    </div>
  )
}

export default LevelTabs