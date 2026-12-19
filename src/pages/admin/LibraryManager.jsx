import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase.js'
import { libraryKinds, kindOrder } from '../../data/library.js'

const emptyForm = { title: '', url: '', description: '', author: '' }

function LibraryManager() {
  const [kind, setKind] = useState('newsletter')
  const [tick, setTick] = useState(0)
  const [state, setState] = useState({ kind: null, items: [], error: null })
  const [form, setForm] = useState(emptyForm)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)

  useEffect(() => {
    let active = true

    supabase
      .from('library_items')
      .select('*')
      .eq('kind', kind)
      .order('created_at', { ascending: false })
      .then(({ data, error }) => {
        if (active) {
          setState({ kind, items: data ?? [], error: error?.message ?? null })
        }
      })

    return () => {
      active = false
    }
  }, [kind, tick])

  const reload = () => setTick((t) => t + 1)
  const loading = state.kind !== kind
  const config = libraryKinds[kind]

  const addItem = async (e) => {
    e.preventDefault()
    setMsg(null)

    if (!form.title.trim()) return setMsg({ type: 'err', text: 'Please enter a title.' })
    if (!/^https?:\/\//i.test(form.url.trim())) {
      return setMsg({ type: 'err', text: 'The link must start with http:// or https://' })
    }

    setBusy(true)
    const { error } = await supabase.from('library_items').insert({
      kind,
      title: form.title.trim(),
      url: form.url.trim(),
      description: form.description.trim() || null,
      author: form.author.trim() || null,
    })
    setBusy(false)

    if (error) return setMsg({ type: 'err', text: 'Could not add: ' + error.message })

    setForm(emptyForm)
    setMsg({ type: 'ok', text: 'Added.' })
    reload()
  }

  const togglePublished = async (item) => {
    setMsg(null)
    const { error } = await supabase
      .from('library_items')
      .update({ published: !item.published })
      .eq('id', item.id)

    if (error) return setMsg({ type: 'err', text: 'Could not update: ' + error.message })
    reload()
  }

  const deleteItem = async (item) => {
    if (!window.confirm('Delete "' + item.title + '"?')) return

    setMsg(null)
    const { error } = await supabase.from('library_items').delete().eq('id', item.id)

    if (error) return setMsg({ type: 'err', text: 'Could not delete: ' + error.message })
    reload()
  }

  return (
    <>
      <div className="page-header">
        <span className="page-icon">📚</span>
        <h1 className="page-title">Library Manager</h1>
      </div>
      <p className="page-sub">
        Add newsletters, articles, YouTube channels and novels. Every active
        student can see these.
      </p>

      <div className="level-tabs">
        {kindOrder.map((k) => (
          <button
            key={k}
            className={kind === k ? 'level-tab active' : 'level-tab'}
            onClick={() => {
              setKind(k)
              setMsg(null)
            }}
          >
            {libraryKinds[k].title}
          </button>
        ))}
      </div>

      {msg && (
        <div className={msg.type === 'ok' ? 'alert alert-ok' : 'alert alert-err'}>
          {msg.text}
        </div>
      )}

      <h2 className="section-title">Add to {config.title}</h2>

      {kind === 'novel' && (
        <div className="alert alert-err">
          Only add novels that are in the public domain (for example on Project
          Gutenberg) or that you have permission to share.
        </div>
      )}

      <form className="form-card" onSubmit={addItem}>
        <div className="form-grid">
          <div className="form-group">
            <label className="form-label">Title *</label>
            <input
              className="form-input"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Link *</label>
            <input
              className="form-input"
              placeholder="https://..."
              value={form.url}
              onChange={(e) => setForm({ ...form, url: e.target.value })}
            />
          </div>

          {(kind === 'novel' || kind === 'article') && (
            <div className="form-group">
              <label className="form-label">Author</label>
              <input
                className="form-input"
                value={form.author}
                onChange={(e) => setForm({ ...form, author: e.target.value })}
              />
            </div>
          )}

          <div className="form-group">
            <label className="form-label">Short description</label>
            <input
              className="form-input"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>
        </div>

        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Adding...' : 'Add'}
          </button>
        </div>
      </form>

      <h2 className="section-title">Current items</h2>

      {loading && <div className="empty-box">Loading...</div>}
      {!loading && state.error && (
        <div className="empty-box">Could not load: {state.error}</div>
      )}
      {!loading && !state.error && state.items.length === 0 && (
        <div className="empty-box">Nothing added yet.</div>
      )}

      {!loading && !state.error && state.items.length > 0 && (
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: '640px' }}>
            <thead>
              <tr>
                <th>Title</th>
                <th>Link</th>
                <th>Visible</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {state.items.map((item) => (
                <tr key={item.id}>
                  <td>
                    {item.title}
                    {item.author && <span className="cell-sub">by {item.author}</span>}
                  </td>
                  <td>
                    <a href={item.url} target="_blank" rel="noopener noreferrer" className="table-link">
                      Open
                    </a>
                  </td>
                  <td>
                    <span className={item.published ? 'badge badge-green' : 'badge badge-grey'}>
                      {item.published ? 'Visible' : 'Hidden'}
                    </span>
                  </td>
                  <td>
                    <button
                      className="btn btn-outline btn-small"
                      onClick={() => togglePublished(item)}
                    >
                      {item.published ? 'Hide' : 'Show'}
                    </button>{' '}
                    <button
                      className="btn btn-outline btn-small"
                      onClick={() => deleteItem(item)}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

export default LibraryManager