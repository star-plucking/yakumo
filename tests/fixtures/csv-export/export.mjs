export function exportCsv(rows) {
  const csv = rows.map(row => row.join(',')).join('\r\n') + '\r\n'
  return Buffer.from(csv, 'latin1')
}
