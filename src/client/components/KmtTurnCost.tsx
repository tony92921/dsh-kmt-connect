/**
 * Per-turn Kuaimitu cost pill in the finalized assistant action row.
 *
 * DSH already records provider-reported token buckets and routes on each
 * completed Turn. This component joins that Turn fact with the persisted
 * Kuaimitu price catalog and renders `快米兔 · 本轮消耗 ¥x` beside the native
 * copy/branch/usage actions. Estimation details are available as a tooltip.
 *
 * @module dsh-kmt-connect/client/components/KmtTurnCost
 */

import { useEffect, type ReactNode } from 'react'
import type { KmtTurnCostProps } from '../turn-cost-seat.types'
import { estimateTurnCost, formatCnyCost } from '../../shared/turn-cost'
import { ensureAuxiliaryUsage } from '../aux-usage-cache'
import { ensureModelPrices } from '../model-price-cache'

function countText(value: number): string {
  return value.toLocaleString('en-US')
}

/**
 * Render one Turn's estimated cost, when the Turn belongs to Kuaimitu.
 * @param props - message id, injected usage/price hooks, and translator.
 * @returns a plain metadata text span, or null when not applicable.
 */
export function KmtTurnCost({ messageId, useTurnSpend, useModelPrices, t }: KmtTurnCostProps): ReactNode {
  const facts = useTurnSpend(messageId, value => value)
  const prices = useModelPrices(value => value)

  useEffect(() => {
    void ensureAuxiliaryUsage()
    void ensureModelPrices()
    const retry = setTimeout(() => { void ensureAuxiliaryUsage(true) }, 2_500)
    return () => { clearTimeout(retry) }
  }, [messageId])

  if (facts === undefined || prices === undefined) return null
  const result = estimateTurnCost(facts, prices)
  if (!result.ok) {
    if (result.reason === 'no-route' || result.reason === 'non-kuaimitu') return null
    const unavailable = t('cost.unavailable')
    return (
      <span className="dshkmt-turn-cost" data-turn-cost="unavailable" title={unavailable}>
        {unavailable}
      </span>
    )
  }

  const { value } = result
  const hasSub = value.subagentCny > 0
  const hasHelper = value.helperCny > 0
  const mainText = formatCnyCost(value.mainCny)
  const subText = formatCnyCost(value.subagentCny)
  const helperText = formatCnyCost(value.helperCny)
  // Only real subagent calls (purpose `subagent` / parentSession) are 子;
  // auto-review, compaction, title generation and similar calls are 辅助.
  const parts: string[] = []
  if (value.mainPriced && (hasSub || hasHelper)) parts.push(t('cost.partMain', { cost: mainText }))
  if (hasSub) parts.push(t('cost.partSub', { cost: subText }))
  if (hasHelper) parts.push(t('cost.partHelper', { cost: helperText }))
  const label = parts.length === 0
    ? t('cost.turnSpend', { cost: formatCnyCost(value.totalCny) })
    : parts.length === 1 && value.mainPriced
      ? t('cost.turnSpend', { cost: mainText })
      : t('cost.turnSpendBreakdown', { parts: parts.join(t('cost.partSeparator')) })
  const auxParts: string[] = []
  if (hasSub) auxParts.push(t('cost.partSub', { cost: subText }))
  if (hasHelper) auxParts.push(t('cost.partHelper', { cost: helperText }))
  const auxiliary = auxParts.length > 0
    ? t('cost.auxiliary', { aux: auxParts.join(t('cost.auxSeparator')) })
    : ''
  const title = value.mainPriced
    ? t('cost.tip', {
      model: value.model,
      tier: value.tier,
      input: countText(value.inputTokens),
      cacheRead: countText(value.cacheReadTokens),
      cacheWrite: countText(value.cacheWriteTokens),
      output: countText(value.outputTokens),
      aux: auxiliary,
    })
    : t('cost.tipSubOnly', {
      models: [...new Set(value.auxiliary.map((call) => call.model))].join(', '),
      parts: parts.join(t('cost.partSeparator')),
    })
  return (
    <span
      className="dshkmt-turn-cost"
      data-turn-cost="estimated"
      data-cost-cny={String(Number(value.totalCny.toFixed(8)))}
      data-main-cny={String(Number(value.mainCny.toFixed(8)))}
      data-aux-cny={String(Number(value.auxiliaryCny.toFixed(8)))}
      data-sub-cny={String(Number(value.subagentCny.toFixed(8)))}
      data-helper-cny={String(Number(value.helperCny.toFixed(8)))}
      title={title}
    >
      {label}
    </span>
  )
}
