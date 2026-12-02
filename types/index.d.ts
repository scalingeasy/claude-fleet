export type Tone = 'working' | 'attention' | 'ready' | 'shell' | 'unknown'

export type FleetSession = {
  id: string
  pid: number
  name: string
  cwd: string
  project: string
  status: string
  tone: Tone
  since: number
  quietMs: number
  startedAt: number
  isSelf: boolean
  branch: string
  title: string
  last: string
}

export type FleetView = {
  sessions: FleetSession[]
  tick: number
  now: number
  hasSlack: boolean
}

export type FleetBrief = {
  text: string
  at: number
  isBusy: boolean
}

declare module 'claude-code' {
  interface PluginState {
    fleet: { view: Shaped<FleetView>; brief: Shaped<FleetBrief> }
  }
}
