function thousandths(text: string) {
  const [whole, fraction = ''] = text.replace(/^-/, '').split('.')
  return (
    BigInt(whole + fraction.padEnd(3, '0')) * (text.startsWith('-') ? -1n : 1n)
  )
}

export function decimalDifference(observed: string, recorded: string) {
  const result = thousandths(observed) - thousandths(recorded)
  const absolute = result < 0n ? -result : result
  return (
    (result < 0n ? '-' : '') +
    absolute / 1000n +
    '.' +
    String(absolute % 1000n).padStart(3, '0')
  )
}
