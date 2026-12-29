"""Generate or verify the synthetic §7.6, B1 and M1-M4 framing examples with Python 3."""
import argparse
import base64
import hashlib
import json
import struct
from pathlib import Path


def digest(data):
    return hashlib.sha256(data).digest()


def document(kind, length, request_id):
    header = struct.pack("<8sHHII", b"BOTAMRK1", 1, kind, length, request_id)
    return header + bytes([7]) * (length - len(header))


def examples():
    docs = [document(2, 200, 1), document(3, 402, 2), document(3, 217, 3)]
    index = b"".join(struct.pack("<I", len(doc)) + digest(doc) for doc in docs)
    payload = b"".join(docs)
    session = 7
    prepare = struct.pack("<BBHQ16s16sI32sI", 0x32, 2, 0, session, bytes([1]) * 16,
                          bytes([2]) * 16, 3, bytes([4]) * 32, 5)
    descriptor = struct.pack("<BBHQII32s32s32s", 0xb2, 2, 0, session, len(docs), len(payload),
                             bytes([7]) * 32, digest(index), digest(payload))
    path = "/recordings/02020202-0202-0202-0202-020202020202/3/markers"

    def response(offset, data):
        return {"status": 206 if offset else 200, "content_length": str(len(data) - offset),
                "etag": '"' + digest(data).hex() + '"', "content_encoding": None,
                "content_range": f"bytes {offset}-{len(data)-1}/{len(data)}" if offset else None}

    count = 2
    total = 261 + 192 * count
    batch_id = bytes(range(1, 17))
    envelope = struct.pack(">8sHHHBB", b"BOTAWFB1", 16, 1, 3, 0, count) + bytes(total - 16)
    frames = []
    for offset in range(0, total, 176):
        data = envelope[offset:offset+176]
        flags = int(offset == 0) | (int(offset+len(data) == total) << 1)
        frames.append((struct.pack(">BBHH", 1, flags, total, offset) + data).hex())
    assert b"".join(bytes.fromhex(f)[6:] for f in frames) == envelope
    grant = bytes([8]) * 16
    challenge = bytes(range(16, 32))
    probe = bytes([1, 1]) + grant + challenge
    assert len(probe) == 34
    return {
        "off_lookup": {
            "uuid": "B07A000B-000A-1000-8000-00805F9B34FB",
            "capability_hex": "0101",
            "off_request_hex": probe.hex(),
            "off_response_hex": (probe + bytes([0])).hex(),
            "reject_closing_hex": (probe + bytes([4])).hex(),
        },
        "prefix": {
            "uuid": "B07A000B-0009-1000-8000-00805F9B34FB",
            "disabled_hex": "0100", "ble_only_hex": "0101", "wifi_and_ble_hex": "0103",
            "invalid_hex": ["0102", "0104", "0203", "01"],
        },
        "batch": {
            "uuid": "B07A000B-0008-1000-8000-00805F9B34FB",
            "capability_hex": struct.pack(">BBH", 1, count, total).hex(),
            "batch_id": batch_id.hex(), "mtu": 185, "writes_hex": frames,
            "ack_hex": (bytes([1, count]) + batch_id + digest(envelope)).hex(),
        },
        "notice": "Framing only. The document bodies are synthetic filler. No valid grants, signatures or ciphertext.",
        "radio": {"hex": "01070304010202002a000000",
                  "decoded": {"supported": 7, "available": 3, "transfer": 4, "constraint": 1,
                              "sta": 2, "route": 2, "sequence": 42},
                  "invalid_available_outside_supported": "01070804010202002a000000"},
        "marked": {
            "prepare_hex": prepare.hex(), "descriptor_hex": descriptor.hex(),
            "index_path": path + "/index", "index_hex": index.hex(), "index_response": response(0, index),
            "bundle_path": path, "bundle_hex": payload.hex(),
            "documents": [len(doc) for doc in docs],
            "ranges": [{"offset": offset, "response": response(offset, payload)} for offset in (0, 200, 602)],
        },
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--print-json", action="store_true", help="Print the reference fixture")
    args = parser.parse_args()
    if args.print_json:
        print(json.dumps(examples(), indent=2))
    else:
        path = Path(__file__).with_name("local-wifi-extensions.json")
        if json.loads(path.read_text(encoding="utf-8")) != examples():
            raise SystemExit("Extension examples differ from the reference")
        print("0009, 000A OFF lookup, B1 capability, writes and ACK, RADIO_STATUS, marked PREPARE, descriptor, index and three range responses passed.")
