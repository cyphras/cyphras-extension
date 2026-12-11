// Port of stellar-identicon-js 1.0.0 (https://github.com/Lobstrco/stellar-identicon-js, Apache-2.0,
// see stellar-identicon.LICENSE.txt); it draws the same pixels so existing avatars do not change.

const GRID = 7
const HALF = Math.ceil(GRID / 2)
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

function decodeBase32(input: string): number[] {
  const out: number[] = []
  let shift = 8
  let carry = 0
  for (const char of input.toUpperCase()) {
    const symbol = Math.max(BASE32.indexOf(char), 0)
    shift -= 5
    if (shift > 0) {
      carry |= symbol << shift
    } else if (shift < 0) {
      out.push(carry | (symbol >> -shift))
      shift += 8
      carry = (symbol << shift) & 0xff
    } else {
      out.push(carry | symbol)
      shift = 8
      carry = 0
    }
  }
  if (shift !== 8 && carry !== 0) out.push(carry)
  return out
}

function bit(bytes: number[], position: number): boolean {
  return ((bytes[Math.floor(position / 8)] ?? 0) & (1 << (7 - (position % 8)))) !== 0
}

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const i = Math.floor(h * 6)
  const f = h * 6 - i
  const p = v * (1 - s)
  const q = v * (1 - f * s)
  const t = v * (1 - (1 - f) * s)
  const [r, g, b] = [
    [v, t, p],
    [q, v, p],
    [p, v, t],
    [p, q, v],
    [t, p, v],
    [v, p, q],
  ][i % 6]
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)]
}

export function createStellarIdenticon(address: string, size = 210): HTMLCanvasElement {
  const bytes = decodeBase32(address).slice(2, 16)
  const pattern = bytes.slice(1)
  const filled = Array.from({ length: GRID }, () => Array<boolean>(GRID).fill(false))
  for (let column = 0; column < HALF; column++) {
    for (let row = 0; row < GRID; row++) {
      if (bit(pattern, column + row * HALF)) {
        filled[row][column] = true
        filled[row][GRID - column - 1] = true
      }
    }
  }

  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx || bytes.length === 0) return canvas
  const [r, g, b] = hsvToRgb(bytes[0] / 255, 0.7, 0.8)
  ctx.fillStyle = `rgb(${r}, ${g}, ${b})`
  const cell = size / GRID
  for (let row = 0; row < GRID; row++) {
    for (let column = 0; column < GRID; column++) {
      if (filled[row][column]) ctx.fillRect(cell * column, cell * row, cell, cell)
    }
  }
  return canvas
}
