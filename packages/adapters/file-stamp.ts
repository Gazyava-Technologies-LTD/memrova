import type { BigIntStats } from 'node:fs'

export function fileStamp(info: BigIntStats) {
  return [info.dev, info.ino, info.mode, info.nlink, info.size, info.mtimeNs, info.ctimeNs].join(':')
}
