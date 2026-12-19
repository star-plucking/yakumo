import {strict as assert} from 'node:assert'
import {test} from 'node:test'
import {exportCsv} from './export.mjs'

test('Excel 打开 UTF-8 中文 CSV，含 BOM 和 CRLF',()=>{
  const data=exportCsv([['城市','数量'],['杭州','3'],['上海','1']])
  assert.deepEqual(data,Buffer.from('\uFEFF城市,数量\r\n杭州,3\r\n上海,1\r\n','utf8'))
})
