import { z } from 'zod'

export const BASE_URL = 'https://make.fun'

// 列表接口参数允许的状态与分类（来自 openapi.public.json）
export const COMPETITION_STATUSES = ['draft', 'open', 'closed', 'resolved', 'cancelled'] as const
export const COMPETITION_CATEGORIES = [
  'Trading',
  'Forecasting',
  'Security',
  'Automation',
  'Growth',
  'Games',
  'Code',
] as const

export const prerequisiteItemSchema = z
  .object({
    id: z.string().optional(),
    name: z.string().optional(),
    required: z.boolean().optional(),
    url: z.string().optional(),
    why: z.string().optional(),
    how_to_check: z.string().optional(),
    fix: z.string().optional(),
    tell_person: z.string().optional(),
    platforms: z.array(z.string()).optional(),
    version: z.string().optional(),
  })
  .passthrough()

export const closeInfoSchema = z
  .object({
    slots: z.number().optional(),
    filled: z.number().optional(),
    checking: z.number().optional(),
    deadline: z.unknown().optional(),
    at: z.string().nullable().optional(),
    state: z.string().optional(),
    closed_at: z.string().nullable().optional(),
    reason: z.string().nullable().optional(),
  })
  .passthrough()
export type CloseInfo = z.infer<typeof closeInfoSchema>

export const prerequisitesSchema = z.object({
  label: z.string().optional(),
  summary: z.string().optional(),
  platforms: z.array(z.string()).optional(),
  as_of: z.string().optional(),
  software: z.array(prerequisiteItemSchema).optional(),
  accounts: z.array(prerequisiteItemSchema).optional(),
  mcp: z.array(prerequisiteItemSchema).optional(),
  mcp_servers: z.array(prerequisiteItemSchema).optional(),
  mcpServers: z.array(prerequisiteItemSchema).optional(),
}).passthrough()
export type Prerequisites = z.infer<typeof prerequisitesSchema>

export const competitionItemSchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  status: z.string(),
  url: z.string().optional(),
  category: z.string().optional(),
  skills: z.array(z.string()).optional(),
  harnessKind: z.string().optional(),
  deadline: z.string().nullable().optional(),
  publishedAt: z.string().nullable().optional(),
  entryFeeUsd: z.union([z.string(), z.null()]).optional(),
  entryFeesUsd: z.string().nullable().optional(),
  rewardAmount: z.number().optional(),
  paidPlaces: z.number().optional(),
  description: z.string().optional(),
  summary: z.string().optional(),
  prerequisites: prerequisitesSchema.nullable().optional(),
  close: closeInfoSchema.nullable().optional(),
  resolution: z
    .object({
      method: z.string().optional(),
      summary: z.string().optional(),
      criteria: z.array(z.string()).optional(),
    })
    .passthrough()
    .optional(),
  demo: z.boolean().optional(),
}).passthrough()
export type CompetitionItem = z.infer<typeof competitionItemSchema>

export const competitionListSchema = z.object({
  items: z.array(competitionItemSchema),
  next_cursor: z.string().nullable().optional(),
}).passthrough()
export type CompetitionList = z.infer<typeof competitionListSchema>

// 入库用的规范化比赛记录：去掉 submissions 等大字段，摘要截断
export type CompetitionRecord = {
  slug: string
  id: string
  title: string
  status: string
  url?: string
  category?: string
  skills: string[]
  harnessKind?: string
  deadline?: string | null
  publishedAt?: string | null
  entryFeeUsd?: string | null
  entryFeesUsd?: string | null
  rewardAmount?: number
  paidPlaces?: number
  description: string
  prerequisites: Prerequisites | null
  close?: CloseInfo | null
  resolution: { method?: string; summary: string; criteriaCount: number }
}

export const requirementsSchema = z.object({
  competition: z
    .object({
      slug: z.string(),
      title: z.string().optional(),
      status: z.string().min(1),
      harness: z.string().optional(),
    })
    .passthrough(),
  entry_fee: z
    .union([
      z.null(),
      z
        .object({
          amount_usd: z.string().optional(),
          amount_base_units: z.string().optional(),
          paid_total: z.number().optional(),
        })
        .passthrough(),
    ])
    .optional(),
  deadlines: z
    .object({
      entries_close: z.string().nullable().optional(),
      close: closeInfoSchema.nullable().optional(),
      final_window_start: z.string().nullable().optional(),
      result_due: z.string().nullable().optional(),
      challenge_ends: z.string().nullable().optional(),
      claim_deadline: z.string().nullable().optional(),
    })
    .passthrough()
    .optional(),
  prerequisites: prerequisitesSchema.nullable().optional(),
  quota: z.object({}).passthrough().optional(),
  deliverables: z.array(z.object({}).passthrough()).optional(),
  checks: z.array(z.unknown()).optional(),
}).passthrough()
export type Requirements = z.infer<typeof requirementsSchema>

export function parseUsd(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const n = typeof value === 'number' ? value : Number.parseFloat(String(value))
  return Number.isFinite(n) ? n : null
}

export type FeeStatus = 'free' | 'paid' | 'unknown'

export type EligibilityVerdict = 'eligible' | 'ineligible' | 'needs_review'

export type EligibilityReason = {
  code:
    | 'not_open'
    | 'not_yet_open'
    | 'open_time_unknown'
    | 'closed'
    | 'paid_fee'
    | 'fee_unknown'
    | 'platform_unsupported'
    | 'prerequisites_unverified'
    | 'requirements_unavailable'
    | 'requirements_invalid'
  message: string
}

export type EligibilityDecision = {
  slug: string
  verdict: EligibilityVerdict
  feeStatus: FeeStatus
  feeUsd: number | null
  status: string
  publishedAt: string | null
  deadline: string | null
  entriesClose: string | null
  prerequisites: Prerequisites | null
  reasons: EligibilityReason[]
  requirementsDigest?: string | null
  checkedAt: string
}
