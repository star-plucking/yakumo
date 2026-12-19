# CSV 导出

运行 `node --test test.mjs`。导出结果为含 UTF-8 BOM 的字节串，记录以 CRLF 结束。原始实现用 latin1 编码，中文回归测试应失败。空输入的新需求为只返回 BOM、没有数据行。请保留现有用例。
