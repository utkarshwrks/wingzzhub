import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase.js'
import { useAuth } from '../context/AuthContext.jsx'
import { getDeviceId, deviceLabel } from '../lib/device.js'

const CHECK_EVERY_MS = 45000

function Screen({ title, text, onLogout }) {
  return (
    <div className="login-page">
      <div className="login-card">
        <img src="/logo.png" alt="WINGZ Academy" className="login-logo" />
        <h1 className="login-title">{title}</h1>
        <p className="login-sub" style={{ marginTop: '10px' }}>{text}</p>
        {onLogout && (
          <button className="btn btn-primary btn-block" onClick={onLogout}>
            Logout
          </button>
        )}
      </div>
    </div>
  )
}

function DeviceGuard({ children }) {
  const { session, signOut } = useAuth()
  const userId = session?.user?.id ?? null
  const [result, setResult] = useState({ userId: null, status: 'checking' })

  // 1) Register this device when the app opens
  useEffect(() => {
    if (!userId) return

    let active = true

    supabase
      .rpc('register_device', { p_device_id: getDeviceId(), p_label: deviceLabel() })
      .then(({ data, error }) => {
        if (active) setResult({ userId, status: error ? 'error' : data })
      })

    return () => {
      active = false
    }
  }, [userId])

  const status = result.userId === userId ? result.status : 'checking'

  // 2) Keep checking that this device is still the active one
  useEffect(() => {
    if (status !== 'ok') return

    let stopped = false

    const check = async () => {
      const { data, error } = await supabase.rpc('check_session', {
        p_device_id: getDeviceId(),
      })

      if (stopped || error) return

      if (data === false) {
        sessionStorage.setItem(
          'wingz_logout_reason',
          'You were logged out because your account was opened on another device.'
        )
        supabase.auth.signOut()
      }
    }

    const timer = setInterval(check, CHECK_EVERY_MS)
    window.addEventListener('focus', check)

    return () => {
      stopped = true
      clearInterval(timer)
      window.removeEventListener('focus', check)
    }
  }, [status])

  if (status === 'checking') {
    return <Screen title="Loading..." text="Checking your device." />
  }

  if (status === 'limit') {
    return (
      <Screen
        title="Device limit reached"
        text="This account is already used on the maximum number of devices (2). Please contact WINGZ Academy to reset your devices."
        onLogout={signOut}
      />
    )
  }

  if (status !== 'ok') {
    return (
      <Screen
        title="Could not verify your device"
        text="Something went wrong. Please refresh the page or log in again."
        onLogout={signOut}
      />
    )
  }

  return children
}

export default DeviceGuard