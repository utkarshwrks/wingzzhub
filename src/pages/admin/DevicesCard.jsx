import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase.js'
import { formatDateTime } from '../../lib/dates.js'

function DevicesCard({ student }) {
  const [tick, setTick] = useState(0)
  const [state, setState] = useState({ key: null, devices: [], error: null })
  const [msg, setMsg] = useState(null)
  const key = `${student.id}|${tick}`

  useEffect(() => {
    let active = true

    supabase
      .from('student_devices')
      .select('*')
      .eq('student_id', student.id)
      .order('last_seen', { ascending: false })
      .then(({ data, error }) => {
        if (active) {
          setState({ key, devices: data ?? [], error: error?.message ?? null })
        }
      })

    return () => {
      active = false
    }
  }, [key, student.id])

  const loading = state.key !== key
  const reload = () => setTick((t) => t + 1)

  const removeOne = async (device) => {
    if (!window.confirm('Remove this device (' + (device.label || 'Unknown') + ')?')) return

    setMsg(null)
    const { error } = await supabase
      .from('student_devices')
      .delete()
      .eq('student_id', student.id)
      .eq('device_id', device.device_id)

    if (error) return setMsg('Could not remove the device: ' + error.message)
    reload()
  }

  const resetAll = async () => {
    if (!window.confirm('Remove all devices of ' + student.full_name + '? They can log in again on up to 2 devices.')) return

    setMsg(null)
    const removed = await supabase
      .from('student_devices')
      .delete()
      .eq('student_id', student.id)

    if (removed.error) return setMsg('Could not reset: ' + removed.error.message)

    await supabase.from('students').update({ device_id: null }).eq('id', student.id)
    reload()
  }

  return (
    <>
      <h2 className="section-title">Devices</h2>
      <div className="form-card">
        <p className="form-hint" style={{ marginBottom: '10px' }}>
          A student can use up to 2 devices, one at a time. If the student
          changes phone or laptop, remove the old device here.
        </p>

        {msg && <div className="alert alert-err">{msg}</div>}
        {loading && <p className="page-sub">Loading...</p>}
        {!loading && state.error && <div className="alert alert-err">{state.error}</div>}

        {!loading && !state.error && state.devices.length === 0 && (
          <div className="empty-box">No device has been used yet.</div>
        )}

        {!loading && !state.error && state.devices.length > 0 && (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Device</th>
                  <th>First used</th>
                  <th>Last used</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {state.devices.map((device) => (
                  <tr key={device.device_id}>
                    <td>
                      {device.label || 'Unknown'}{' '}
                      {student.device_id === device.device_id && (
                        <span className="badge badge-green">Active</span>
                      )}
                    </td>
                    <td>{formatDateTime(device.first_seen)}</td>
                    <td>{formatDateTime(device.last_seen)}</td>
                    <td>
                      <button className="btn btn-outline btn-small" onClick={() => removeOne(device)}>
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="form-actions">
          <button
            className="btn btn-danger"
            onClick={resetAll}
            disabled={loading || state.devices.length === 0}
          >
            Reset all devices
          </button>
        </div>
      </div>
    </>
  )
}

export default DevicesCard