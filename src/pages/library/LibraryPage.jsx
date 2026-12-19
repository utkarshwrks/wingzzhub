import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase.js'
import { libraryKinds } from '../../data/library.js'

function LibraryPage({ kind }) {
  const config = libraryKinds[kind]
  const [state, setState] = useState({ kind: null, items: [], error: null })

  useEffect(() => {
    let active = true

    supabase
      .from('library_items')
      .select('*')
      .eq('kind', kind)
      .eq('published', true)
      .order('created_at', { ascending: false })
      .then(({ data, error }) => {
        if (active) {
          setState({ kind, items: data ?? [], error: error?.message ?? null })
        }
      })

    return () => {
      active = false
    }
  }, [kind])

  const loading = state.kind !== kind

  return (
    <>
      <div className="page-header">
        <span className="page-icon">{config.icon}</span>
        <h1 className="page-title">{config.title}</h1>
      </div>
      <p className="page-sub">{config.description}</p>

      {loading && <div className="empty-box">Loading...</div>}

      {!loading && state.error && (
        <div className="empty-box">Could not load this page: {state.error}</div>
      )}

      {!loading && !state.error && state.items.length === 0 && (
        <div className="empty-box">
          <div style={{ fontSize: '2rem' }}>🚧</div>
          <strong>Nothing here yet</strong>
          <p>New items will be added soon.</p>
        </div>
      )}

      {!loading && !state.error && state.items.length > 0 && (
        <div className="card-grid" style={{ marginTop: '16px' }}>
          {state.items.map((item) => (
            <div className="notes-card" key={item.id}>
              <div className="notes-icon">{config.icon}</div>
              <div className="notes-body">
                <h3>{item.title}</h3>
                {item.author && <p>by {item.author}</p>}
                {item.description && <p>{item.description}</p>}
                <a
                  className="btn btn-outline btn-small"
                  style={{ display: 'inline-block', marginTop: '10px', textDecoration: 'none' }}
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {config.action} →
                </a>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  )
}

export default LibraryPage