import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase.js'
import { courses } from '../../data/pages.js'
import { allLevels } from '../../lib/levels.js'

const MAX_BYTES = 10 * 1024 * 1024
const allowedExt = ['pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'txt', 'png', 'jpg', 'jpeg']

const emptyForm = { title: '', body: '', file_url: '', sort_order: '', published: true }

function ContentManager() {
  const [courseId, setCourseId] = useState(courses[0].id)
  const [slug, setSlug] = useState(courses[0].topics[0].slug)
  const [level, setLevel] = useState('Basic')
  const [tick, setTick] = useState(0)
  const [state, setState] = useState({ key: null, items: [], error: null })
  const [form, setForm] = useState(emptyForm)
  const [file, setFile] = useState(null)
  const [inputKey, setInputKey] = useState(0)
  const [editing, setEditing] = useState(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)

  const course = courses.find((c) => c.id === courseId)
  const pagePath = `${course.path}/${slug}`
  const key = `${pagePath}|${level}|${tick}`

  useEffect(() => {
    let active = true

    supabase
      .from('content')
      .select('*')
      .eq('page_path', pagePath)
      .eq('level', level)
      .order('sort_order')
      .order('id')
      .then(({ data, error }) => {
        if (active) setState({ key, items: data ?? [], error: error?.message ?? null })
      })

    return () => {
      active = false
    }
  }, [key, pagePath, level])

  const loading = state.key !== key
  const reload = () => setTick((t) => t + 1)
  const ok = (text) => setMsg({ type: 'ok', text })
  const fail = (text) => setMsg({ type: 'err', text })

  const resetForm = () => {
    setForm(emptyForm)
    setFile(null)
    setInputKey((k) => k + 1)
    setEditing(null)
  }

  const changeCourse = (id) => {
    const next = courses.find((c) => c.id === id)
    setCourseId(id)
    setSlug(next.topics[0].slug)
    setMsg(null)
    resetForm()
  }

  const changeTopic = (value) => {
    setSlug(value)
    setMsg(null)
    resetForm()
  }

  const changeLevel = (value) => {
    setLevel(value)
    setMsg(null)
    resetForm()
  }

  const startEdit = (item) => {
    setEditing(item)
    setForm({
      title: item.title,
      body: item.body ?? '',
      file_url: item.file_url ?? '',
      sort_order: String(item.sort_order ?? ''),
      published: item.published,
    })
    setFile(null)
    setInputKey((k) => k + 1)
    setMsg(null)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const openFile = async (path) => {
    const { data, error } = await supabase.storage
      .from('content-files')
      .createSignedUrl(path, 120)

    if (error || !data?.signedUrl) return fail('Could not open the file.')
    window.open(data.signedUrl, '_blank', 'noopener')
  }

  const save = async (e) => {
    e.preventDefault()
    setMsg(null)

    if (!form.title.trim()) return fail('Please enter a title.')

    const link = form.file_url.trim()
    if (link && !/^https?:\/\//i.test(link)) {
      return fail('The link must start with http:// or https://')
    }

    if (file) {
      const ext = file.name.split('.').pop().toLowerCase()
      if (!allowedExt.includes(ext)) {
        return fail('This file type is not allowed. Use PDF, Word, PowerPoint, Excel, text or an image.')
      }
      if (file.size > MAX_BYTES) return fail('The file must be smaller than 10 MB.')
    }

    const hasSomething = form.body.trim() || link || file || editing?.file_path
    if (!hasSomething) return fail('Please add some notes, a link or a file.')

    const order = form.sort_order === '' ? state.items.length + 1 : Number(form.sort_order)
    if (Number.isNaN(order)) return fail('The order must be a number.')

    setBusy(true)

    let uploadedPath = null

    if (file) {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_')
      uploadedPath = `${courseId}/${Date.now()}-${safeName}`

      const up = await supabase.storage
        .from('content-files')
        .upload(uploadedPath, file, { upsert: false })

      if (up.error) {
        setBusy(false)
        return fail('Upload failed: ' + up.error.message)
      }
    }

    const payload = {
      course: courseId,
      page_path: pagePath,
      level,
      title: form.title.trim(),
      body: form.body.trim() || null,
      file_url: link || null,
      sort_order: order,
      published: form.published,
    }

    if (uploadedPath) {
      payload.file_path = uploadedPath
      payload.file_name = file.name
    }

    const result = editing
      ? await supabase.from('content').update(payload).eq('id', editing.id)
      : await supabase.from('content').insert(payload)

    if (result.error) {
      if (uploadedPath) await supabase.storage.from('content-files').remove([uploadedPath])
      setBusy(false)
      return fail('Could not save: ' + result.error.message)
    }

    if (editing && uploadedPath && editing.file_path) {
      await supabase.storage.from('content-files').remove([editing.file_path])
    }

    setBusy(false)
    resetForm()
    ok(editing ? 'Changes saved.' : 'Added.')
    reload()
  }

  const togglePublished = async (item) => {
    setMsg(null)
    const { error } = await supabase
      .from('content')
      .update({ published: !item.published })
      .eq('id', item.id)

    if (error) return fail('Could not update: ' + error.message)
    reload()
  }

  const deleteItem = async (item) => {
    if (!window.confirm('Delete "' + item.title + '"?')) return

    setMsg(null)
    const { error } = await supabase.from('content').delete().eq('id', item.id)

    if (error) return fail('Could not delete: ' + error.message)

    if (item.file_path) {
      await supabase.storage.from('content-files').remove([item.file_path])
    }

    if (editing?.id === item.id) resetForm()
    reload()
  }

  return (
    <>
      <div className="page-header">
        <span className="page-icon">🗂️</span>
        <h1 className="page-title">Content Manager</h1>
      </div>
      <p className="page-sub">
        Add notes, links and files for each course, topic and level. Students
        see only the content of the courses they have taken.
      </p>

      <div className="toolbar">
        <select className="form-input" value={courseId} onChange={(e) => changeCourse(e.target.value)}>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.icon} {c.title}
            </option>
          ))}
        </select>

        <select className="form-input" value={slug} onChange={(e) => changeTopic(e.target.value)}>
          {course.topics.map((t) => (
            <option key={t.slug} value={t.slug}>
              {t.icon} {t.title}
            </option>
          ))}
        </select>
      </div>

      <div className="level-tabs" style={{ marginTop: 0 }}>
        {allLevels.map((l) => (
          <button
            key={l}
            className={level === l ? 'level-tab active' : 'level-tab'}
            onClick={() => changeLevel(l)}
          >
            {l}
          </button>
        ))}
      </div>

      {msg && (
        <div className={msg.type === 'ok' ? 'alert alert-ok' : 'alert alert-err'}>{msg.text}</div>
      )}

      <h2 className="section-title">
        {editing ? 'Edit item' : 'Add to'} {course.title} › {course.topics.find((t) => t.slug === slug).title} › {level}
      </h2>

      <form className="form-card" onSubmit={save}>
        <div className="form-group">
          <label className="form-label">Title *</label>
          <input
            className="form-input"
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
          />
        </div>

        <div className="form-group">
          <label className="form-label">Notes (optional)</label>
          <textarea
            className="form-input"
            style={{ minHeight: '180px' }}
            placeholder={'# Heading\nA normal paragraph.\n- A bullet point\n- Another bullet point'}
            value={form.body}
            onChange={(e) => setForm({ ...form, body: e.target.value })}
          />
          <div className="form-hint">
            Start a line with &quot;# &quot; for a heading and &quot;- &quot; for a bullet point.
          </div>
        </div>

        <div className="form-grid">
          <div className="form-group">
            <label className="form-label">Link (optional)</label>
            <input
              className="form-input"
              placeholder="https://..."
              value={form.file_url}
              onChange={(e) => setForm({ ...form, file_url: e.target.value })}
            />
          </div>

          <div className="form-group">
            <label className="form-label">
              {editing?.file_path ? 'Replace file (optional)' : 'File (optional, up to 10 MB)'}
            </label>
            <input
              key={inputKey}
              className="form-input"
              type="file"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            {editing?.file_path && !file && (
              <div className="form-hint">Current file: {editing.file_name}</div>
            )}
          </div>

          <div className="form-group">
            <label className="form-label">Order (1, 2, 3...)</label>
            <input
              className="form-input"
              type="number"
              placeholder="Leave empty to add at the end"
              value={form.sort_order}
              onChange={(e) => setForm({ ...form, sort_order: e.target.value })}
            />
          </div>
        </div>

        <label style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '10px' }}>
          <input
            type="checkbox"
            style={{ width: '18px', height: '18px' }}
            checked={form.published}
            onChange={(e) => setForm({ ...form, published: e.target.checked })}
          />
          <span>Visible to students</span>
        </label>

        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Saving...' : editing ? 'Save changes' : 'Add'}
          </button>
          {editing && (
            <button className="btn btn-outline" type="button" onClick={resetForm}>
              Cancel edit
            </button>
          )}
        </div>
      </form>

      <h2 className="section-title">Current items ({loading ? '...' : state.items.length})</h2>

      {loading && <div className="empty-box">Loading...</div>}
      {!loading && state.error && <div className="empty-box">Could not load: {state.error}</div>}
      {!loading && !state.error && state.items.length === 0 && (
        <div className="empty-box">Nothing added here yet.</div>
      )}

      {!loading && !state.error && state.items.length > 0 && (
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: '720px' }}>
            <thead>
              <tr>
                <th>Order</th>
                <th>Title</th>
                <th>Contains</th>
                <th>Visible</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {state.items.map((item) => (
                <tr key={item.id}>
                  <td>{item.sort_order}</td>
                  <td>{item.title}</td>
                  <td>
                    {item.body && <span className="badge badge-grey">Notes</span>}{' '}
                    {item.file_url && (
                      <a className="badge badge-grey" href={item.file_url} target="_blank" rel="noopener noreferrer">
                        Link
                      </a>
                    )}{' '}
                    {item.file_path && (
                      <button className="badge badge-grey" style={{ border: 'none', cursor: 'pointer' }} onClick={() => openFile(item.file_path)}>
                        File
                      </button>
                    )}
                  </td>
                  <td>
                    <span className={item.published ? 'badge badge-green' : 'badge badge-grey'}>
                      {item.published ? 'Visible' : 'Hidden'}
                    </span>
                  </td>
                  <td>
                    <button className="btn btn-outline btn-small" onClick={() => startEdit(item)}>
                      Edit
                    </button>{' '}
                    <button className="btn btn-outline btn-small" onClick={() => togglePublished(item)}>
                      {item.published ? 'Hide' : 'Show'}
                    </button>{' '}
                    <button className="btn btn-outline btn-small" onClick={() => deleteItem(item)}>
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

export default ContentManager