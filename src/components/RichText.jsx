function RichText({ text }) {
  const blocks = []
  let list = []

  const flush = () => {
    if (list.length > 0) {
      blocks.push({ type: 'ul', items: list })
      list = []
    }
  }

  ;(text ?? '').split('\n').forEach((raw) => {
    const line = raw.trim()

    if (!line) {
      flush()
    } else if (line.startsWith('# ')) {
      flush()
      blocks.push({ type: 'h', text: line.slice(2) })
    } else if (/^[-*•]\s+/.test(line)) {
      list.push(line.replace(/^[-*•]\s+/, ''))
    } else {
      flush()
      blocks.push({ type: 'p', text: line })
    }
  })

  flush()

  return (
    <div className="rich">
      {blocks.map((block, i) => {
        if (block.type === 'h') return <h4 key={i}>{block.text}</h4>
        if (block.type === 'ul') {
          return (
            <ul key={i}>
              {block.items.map((item, j) => (
                <li key={j}>{item}</li>
              ))}
            </ul>
          )
        }
        return <p key={i}>{block.text}</p>
      })}
    </div>
  )
}

export default RichText