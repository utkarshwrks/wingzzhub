import { useEffect, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import LevelTabs from './LevelTabs.jsx'
import RichText from './RichText.jsx'
import { supabase } from '../lib/supabase.js'
import { allTopics } from '../data/pages.js'
import { useAccess } from '../hooks/useAccess.js'

function TopicContent({ topic }) {
  const { levelsFor } = useAccess()
  const levels = levelsFor(topic.courseId)
  const [params] = useSearchParams()
  const wanted = params.get('level')
  const [level, setLevel] = useState(
    levels.includes(wanted) ? wanted : (levels[0] ?? '')
  )
  const [state, setState] = useState({ key: null, items: [], error: null })
  const [fileError, setFileError] = useState('')
  const key = `${topic.path}|${level}`

  useEffect(() => {
    if (!level) return

    let active = true

    supabase
      .from('content')
      .select('*')
      .eq('page_path', topic.path)
      .eq('level', level)
      .eq('published', true)
      .order('sort_order')
      .order('id')
      .then(({ data, error }) => {
        if (active) setState({ key, items: data ?? [], error: error?.message ?? null })
      })

    return () => {
      active = false
    }
  }, [key, level, topic.path])

  const openFile = async (path) => {
    setFileError('')

    const { data, error } = await supabase.storage
      .from('content-files')
      .createSignedUrl(path, 120)

    if (error || !data?.signedUrl) {
      return setFileError('Could not open the file. Please try again.')
    }

    window.open(data.signedUrl, '_blank', 'noopener')
  }

  if (levels.length === 0) {
    return (
      <>
        <h1 className="page-title">{topic.title}</h1>
        <div className="empty-box" style={{ marginTop: '16px' }}>
          You are not enrolled in {topic.courseTitle}. Please contact WINGZ
          Academy to join.
        </div>
      </>
    )
  }

  const loading = state.key !== key

  return (
    <>
      <div className="breadcrumb">
        <Link to="/">Home</Link> /{' '}
        <Link to={topic.coursePath}>{topic.courseTitle}</Link> / {topic.title}
      </div>

      <div className="page-header">
        <span className="page-icon">{topic.icon}</span>
        <h1 className="page-title">{topic.title}</h1>
      </div>
      <p className="page-sub">{topic.description}</p>

      <LevelTabs levels={levels} active={level} onChange={setLevel} />

      {fileError && <div className="alert alert-err">{fileError}</div>}

      {loading && <div className="empty-box">Loading...</div>}

      {!loading && state.error && (
        <div className="empty-box">Could not load this page: {state.error}</div>
      )}

      {!loading && !state.error && state.items.length === 0 && (
        <div className="empty-box">
          <div style={{ fontSize: '2rem' }}>🚧</div>
          <strong>
            {topic.title} - {level}
          </strong>
          <p>Content coming soon. Notes will be added here.</p>
        </div>
      )}

      {!loading && !state.error && state.items.length > 0 && (
        <div style={{ display: 'grid', gap: '14px' }}>
          {state.items.map((item) => (
            <div className="content-card" key={item.id}>
              <h3>{item.title}</h3>

              {item.body && <RichText text={item.body} />}

              {(item.file_path || item.file_url) && (
                <div className="content-actions">
                  {item.file_path && (
                    <button
                      className="btn btn-outline btn-small"
                      onClick={() => openFile(item.file_path)}
                    >
                      📎 {item.file_name || 'Open file'}
                    </button>
                  )}

                  {item.file_url && (
                    <a
                      className="btn btn-outline btn-small"
                      href={item.file_url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open link →
                    </a>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  )
}

function TopicPage() {
  const { pathname } = useLocation()
  const topic = allTopics.find((t) => t.path === pathname)

  if (!topic) {
    return (
      <>
        <h1 className="page-title">Page not found</h1>
        <p className="page-sub">
          <Link to="/">Back to Home</Link>
        </p>
      </>
    )
  }

  return <TopicContent key={pathname} topic={topic} />
}

export default TopicPage