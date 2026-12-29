// The base fee can rise by an eighth per block, so twice its current value stays enough for about six full blocks.
export async function suggestFees(rpc) {
  const [block, tip] = await Promise.all([
    rpc.request({ method: 'eth_getBlockByNumber', params: ['latest', false] }),
    rpc.request({ method: 'eth_maxPriorityFeePerGas' }),
  ])
  const baseFee = BigInt(block.baseFeePerGas ?? 0)
  const maxPriorityFeePerGas = BigInt(tip)
  return { baseFee, maxPriorityFeePerGas, maxFeePerGas: baseFee * 2n + maxPriorityFeePerGas }
}
