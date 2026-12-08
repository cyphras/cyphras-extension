import { base32nopad } from '@scure/base'

// A muxed contract address, W...: the version byte 22 << 3, the contract ID, the mux ID as a
// big-endian u64 and a CRC16-XModem checksum, little-endian, in unpadded base32. StrKey in the
// Stellar SDK release this build pins has no encoder for it.
const MUXED_CONTRACT = 22 << 3
const PAYLOAD = 1 + 32 + 8

function crc16(bytes: Uint8Array): number {
  let crc = 0
  for (const b of bytes) {
    crc ^= b << 8
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : crc << 1
  }
  return crc & 0xffff
}

export function encodeMuxedContract(contractId: Uint8Array, id: bigint): string {
  if (contractId.length !== 32) throw new Error('A contract ID is 32 bytes')
  const raw = new Uint8Array(PAYLOAD + 2)
  raw[0] = MUXED_CONTRACT
  raw.set(contractId, 1)
  new DataView(raw.buffer).setBigUint64(33, id, false)
  const crc = crc16(raw.subarray(0, PAYLOAD))
  raw[PAYLOAD] = crc & 0xff
  raw[PAYLOAD + 1] = crc >> 8
  return base32nopad.encode(raw)
}
