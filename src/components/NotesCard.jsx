function NotesCard({ icon = '📄', title, description, level }) {
  return (
    <div className="notes-card">
      <div className="notes-icon">{icon}</div>
      <div className="notes-body">
        <h3>{title}</h3>
        <p>{description}</p>
        {level && <span className="level-badge">{level}</span>}
      </div>
    </div>
  )
}

export default NotesCard