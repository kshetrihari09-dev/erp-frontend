import { describe, it, expect } from 'vitest'
import useAuthStore from './authStore'
import { queryClient } from '@/app/queryClient'

describe('data never carries over between accounts', () => {
  const session = { token: 't', user: {} as any, company: {} as any }

  it.each(['logout', 'sign-in'])('%s drops loaded data', step => {
    useAuthStore.getState().setAuth(session)
    queryClient.setQueryData(['products'], ['account A'])
    if (step === 'logout') useAuthStore.getState().logout()
    else useAuthStore.getState().setAuth(session)
    expect(queryClient.getQueryData(['products'])).toBeUndefined()
  })
})
