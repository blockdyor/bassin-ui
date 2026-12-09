import {useMemo} from 'react'
import {useQuery} from '@tanstack/react-query'
import {parsePoolBlock} from '@/helpers/block'

export function usePoolBlock() {
	const query = useQuery({
		queryKey: ['pool-block'],
		queryFn: async ({signal}) => {
			const response = await fetch('/pool/block.json', {signal, cache: 'no-store'})
			if (!response.ok) return null
			try {
				return parsePoolBlock(await response.json())
			} catch {
				return null
			}
		},
		refetchInterval: 60000,
		retry: false,
	})
	const data = useMemo(() => parsePoolBlock(query.data), [query.data])
	return {...query, data}
}
