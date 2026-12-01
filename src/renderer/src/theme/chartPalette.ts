import type { ResolvedTheme } from './themePreference';

/**
 * ECharts 图表调色板（按解析后的主题取用）：
 * - dark 为历史默认配色（与既有图表视觉完全一致）
 * - light 在浅底上加深语义色与文字/网格，红涨绿跌语义保持不变
 */

export interface ChartPalette {
  /** 轴标签 / 图例 / 昨日虚线 */
  textSecondary: string;
  /** 轴名 */
  textMuted: string;
  /** 主文字（竞价锚点标签等） */
  textPrimary: string;
  /** Y 轴分割线 */
  gridLine: string;
  /** X 轴轴线 */
  axisLine: string;
  /** 午休折叠 markLine 等虚线 */
  markLine: string;
  /** 十字准线 */
  axisPointerLine: string;
  axisPointerCross: string;
  /** tooltip 浮层 */
  tooltipBg: string;
  tooltipBorder: string;
  tooltipText: string;
  tooltipLabelBg: string;
  tooltipLabelText: string;
  tooltipDivider: string;
  /** 涨（红） */
  upStrong: string;
  upSolid: string;
  upFill: string;
  upBar: string;
  upAlert: string;
  /** 跌（绿） */
  downSolid: string;
  downFill: string;
  downBar: string;
  downAlert: string;
  /** 价格曲线（蓝）与量比曲线（紫） */
  priceLine: string;
  priceText: string;
  purpleLine: string;
  purpleText: string;
  purpleMark: string;
  /** 昨日增量柱 / 昨竞价锚点 */
  prevBar: string;
  prevAuction: string;
  /** 异动散点描边 */
  scatterBorder: string;
}

export const DARK_CHART_PALETTE: ChartPalette = {
  textSecondary: '#8b949e',
  textMuted: '#6e7681',
  textPrimary: '#e6edf3',
  gridLine: 'rgba(139, 148, 158, 0.12)',
  axisLine: 'rgba(139, 148, 158, 0.28)',
  markLine: 'rgba(139, 148, 158, 0.35)',
  axisPointerLine: 'rgba(139, 148, 158, 0.5)',
  axisPointerCross: 'rgba(139, 148, 158, 0.45)',
  tooltipBg: 'rgba(13, 17, 23, 0.96)',
  tooltipBorder: 'rgba(139, 148, 158, 0.35)',
  tooltipText: '#e6edf3',
  tooltipLabelBg: '#1f2937',
  tooltipLabelText: '#e6edf3',
  tooltipDivider: 'rgba(139, 148, 158, 0.2)',
  upStrong: '#ff7b72',
  upSolid: '#f85149',
  upFill: 'rgba(248, 81, 73, 0.16)',
  upBar: 'rgba(248, 81, 73, 0.72)',
  upAlert: '#ff7b72',
  downSolid: '#2ea043',
  downFill: 'rgba(46, 160, 67, 0.16)',
  downBar: 'rgba(46, 160, 67, 0.72)',
  downAlert: '#56d364',
  priceLine: '#58a6ff',
  priceText: '#79c0ff',
  purpleLine: '#d2a8ff',
  purpleText: '#d2a8ff',
  purpleMark: 'rgba(210, 168, 255, 0.3)',
  prevBar: 'rgba(139, 148, 158, 0.28)',
  prevAuction: '#8b949e',
  scatterBorder: '#ffffff',
};

export const LIGHT_CHART_PALETTE: ChartPalette = {
  textSecondary: '#57606a',
  textMuted: '#6e7781',
  textPrimary: '#1f2328',
  gridLine: 'rgba(87, 96, 106, 0.16)',
  axisLine: 'rgba(87, 96, 106, 0.32)',
  markLine: 'rgba(87, 96, 106, 0.4)',
  axisPointerLine: 'rgba(87, 96, 106, 0.55)',
  axisPointerCross: 'rgba(87, 96, 106, 0.5)',
  tooltipBg: 'rgba(255, 255, 255, 0.98)',
  tooltipBorder: 'rgba(87, 96, 106, 0.4)',
  tooltipText: '#1f2328',
  tooltipLabelBg: '#eaeef2',
  tooltipLabelText: '#1f2328',
  tooltipDivider: 'rgba(87, 96, 106, 0.2)',
  upStrong: '#cf222e',
  upSolid: '#cf222e',
  upFill: 'rgba(207, 34, 46, 0.14)',
  upBar: 'rgba(207, 34, 46, 0.7)',
  upAlert: '#a40e26',
  downSolid: '#1a7f37',
  downFill: 'rgba(26, 127, 55, 0.14)',
  downBar: 'rgba(26, 127, 55, 0.7)',
  downAlert: '#116329',
  priceLine: '#0969da',
  priceText: '#0550ae',
  purpleLine: '#8250df',
  purpleText: '#8250df',
  purpleMark: 'rgba(130, 80, 223, 0.3)',
  prevBar: 'rgba(87, 96, 106, 0.3)',
  prevAuction: '#57606a',
  scatterBorder: '#ffffff',
};

export function resolveChartPalette(theme: ResolvedTheme): ChartPalette {
  return theme === 'light' ? LIGHT_CHART_PALETTE : DARK_CHART_PALETTE;
}
