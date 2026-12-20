export interface TunnelField {
  key: string
  label: string
  secret: boolean
  required: boolean
  placeholder: string | null
}

export interface TunnelAdapterInfo {
  id: string
  name: string
  description: string
  fields: TunnelField[]
}

export type TunnelState = 'stopped' | 'starting' | 'live' | 'error'

export interface TunnelStatus {
  state: TunnelState
  adapter: string | null
  publicUrl: string | null
  message: string | null
  adapters: TunnelAdapterInfo[]
  savedAdapter: string | null
  savedKeys: string[]
  adaptersDir: string
}
