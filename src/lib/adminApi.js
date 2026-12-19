import { supabase } from './supabase.js'

export async function callAdminFunction(body) {
  if (!supabase) {
    return { ok: false, error: 'Supabase keys are missing. Check the .env.local file.' }
  }

  const { data, error } = await supabase.functions.invoke('admin-users', { body })

  if (error) {
    return {
      ok: false,
      error:
        'Could not reach the server function. Check that the function named admin-users is deployed. (' +
        error.message +
        ')',
    }
  }

  return data ?? { ok: false, error: 'No response from the server.' }
}