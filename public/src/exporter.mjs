// 高级 CSV 导出引擎（懒加载模块）。
// 本文件是“高级导出资源”：只有在用户对已获批设备真正点击“导出 CSV”时，
// 才通过动态 import() 拉取；冷开、基础编辑、获批/取消都不会加载本文件。
// 输出 RFC 4180 风格 CSV：含表头，字段按需加引号转义，UTF-8 BOM 便于 Excel 识别中文。

function csvField(value) {
  const s = String(value ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function format(id, title) {
  const header = 'device,title\r\n';
  const row = `${csvField(id)},${csvField(title)}\r\n`;
  return '﻿' + header + row;
}

export const mime = 'text/csv;charset=utf-8';
export function fileName(id) {
  return `export-${id}.csv`;
}
