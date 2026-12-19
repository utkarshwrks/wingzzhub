import { createContext, useContext, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase.js'

const AuthContext = createContext(null)

const emptyProfile = {
  userId: null,
  student: null,
  isAdmin: false,
  enrollments: [],
}

async function fetchProfile(userId) {
  const [studentRes, adminRes, enrollRes] = await Promise.all([
    supabase.from('students').select('*').eq('id', userId).maybeSingle(),
    supabase.from('admins').select('user_id').eq('user_id', userId).maybeSingle(),
    supabase.from('enrollments').select('course').eq('student_id', userId),
  ])

  return {
    userId,
    student: studentRes.data ?? null,
    isAdmin: !!adminRes.data,
    enrollments: enrollRes.data ?? [],
  }
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null)
  const [initializing, setInitializing] = useState(true)
  const [profile, setProfile] = useState(emptyProfile)

  useEffect(() => {
    if (!supabase) {
      setInitializing(false)
      return
    }

    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setInitializing(false)
    })

    const { data: listener } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession)
    })

    return () => listener.subscription.unsubscribe()
  }, [])

  const userId = session?.user?.id ?? null

  useEffect(() => {
    if (!userId) {
      setProfile(emptyProfile)
      return
    }

    let active = true
    fetchProfile(userId).then((result) => {
      if (active) setProfile(result)
    })

    return () => {
      active = false
    }
  }, [userId])

  const loading = initializing || (userId !== null && profile.userId !== userId)

  const signIn = async (email, password) => {
    if (!supabase) {
      return { error: { message: 'Supabase keys missing. Check the .env.local file.' } }
    }
    return supabase.auth.signInWithPassword({ email, password })
  }

  const signOut = async () => {
    if (supabase) await supabase.auth.signOut()
  }

  const refreshProfile = async () => {
    if (userId) setProfile(await fetchProfile(userId))
  }

  const value = {
    session,
    student: profile.student,
    isAdmin: profile.isAdmin,
    enrollments: profile.enrollments,
    loading,
    configured: !!supabase,
    signIn,
    signOut,
    refreshProfile,
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  return useContext(AuthContext)
}