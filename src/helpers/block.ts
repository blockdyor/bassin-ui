export interface PoolBlockInfo {
	tipHeight: number
	miningBlock: number
	updatedAt?: number
}

export function parsePoolBlock(value: unknown): PoolBlockInfo | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null
	const data = value as Record<string, unknown>
	const tipHeight = data.tipHeight
	const miningBlock = data.miningBlock
	if (
		typeof tipHeight !== 'number' ||
		!Number.isSafeInteger(tipHeight) ||
		tipHeight < 0 ||
		typeof miningBlock !== 'number' ||
		!Number.isSafeInteger(miningBlock) ||
		miningBlock !== tipHeight + 1
	) {
		return null
	}
	const result: PoolBlockInfo = {tipHeight, miningBlock}
	if (typeof data.updatedAt === 'number' && Number.isFinite(data.updatedAt)) {
		result.updatedAt = data.updatedAt
	}
	return result
}
