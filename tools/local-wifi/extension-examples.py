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
    marked = {
        "action": "accept_marked", "request_id": grant.hex(), "descriptor_sha256": digest(descriptor).hex(),
        "off": True, "route": 2, "recording_uuid": "02020202-0202-0202-0202-020202020202",
        "recording_generation": 3,
    }
    return {
        "verified_return": {
            "uuid": "B07A000B-000A-1000-8000-00805F9B34FB",
            "capability_hex": "0103",
            "off_request_hex": probe.hex(),
            "off_response_hex": (probe + bytes([0])).hex(),
            "reject_closing_hex": (probe + bytes([4])).hex(),
            "release_device": {
                "action": "release_device", "request_id": grant.hex(), "return_id": "09" * 16,
                "session_id": "00000000-0000-4000-8000-000000000009",
                "committed_bytes": "1048576", "writer_epoch": "1",
            },
            "restore": {"action": "restore"},
            "accept_marked": marked,
            "marked_recovery": {
                "release_contributor": {"action": "release", "writer_epoch": "3"},
                "dashboard_status": {
                    "state": "needs_reconciliation", "request_id": grant.hex(),
                    "recording_id": "rec_example", "profile": "encrypted_upload_v2",
                    "session_id": "01010101-0101-0101-0101-010101010101", "owner_revision": 5,
                    "can_resume_with_eof": True, "writer_epoch": "3",
                },
                "expired_grant_without_eof": {
                    "dashboard_status": {
                        "state": "needs_reconciliation", "request_id": grant.hex(), "recording_id": "rec_example",
                        "profile": "encrypted_upload_v2", "session_id": "01010101-0101-0101-0101-010101010101",
                        "owner_revision": 5, "writer_epoch": "3", "can_resume_with_eof": True,
                        "can_reauthorize_ble": True, "descriptor_sha256": marked["descriptor_sha256"],
                        "delivery_id": "31" * 16,
                    },
                    "dashboard_request": {
                        "action": "reauthorize_marked_ble", "request_id": grant.hex(), "delivery_id": "31" * 16,
                        "descriptor_sha256": marked["descriptor_sha256"], "writer_epoch": "3", "off": True,
                        "auth_nonce_base64": base64.b64encode(bytes(range(32, 48))).decode("ascii"),
                    },
                    "dashboard_reply": {
                        "state": "phone", "request_id": grant.hex(), "recording_id": "rec_example",
                        "marked_ble_return": True, "writer_epoch": "3", "profile": "encrypted_upload_v2",
                        "session_id": "32323232-3232-4232-8232-323232323232", "owner_revision": 6,
                    },
                },
                "retry_device": {**marked, "previous_writer_epoch": "3"},
                "retry_result": {
                    "state": "device", "request_id": grant.hex(), "recording_id": "rec_example",
                    "profile": "encrypted_upload_v2", "session_id": "01010101-0101-0101-0101-010101010101",
                    "owner_revision": 5, "writer_epoch": "4", "committed_bytes": "1048576",
                },
            },
        },
        "prefix": {
            "uuid": "B07A000B-0009-1000-8000-00805F9B34FB",
            "disabled_hex": "0100", "ble_only_hex": "0101", "wifi_and_ble_hex": "0103",
            "invalid_hex": ["0102", "0104", "0203", "01"],
        },
        "release_device": {"action": "release_device", "request_id": "12" * 16,
                           "session_id": "01010101-0101-4101-8101-010101010101", "return_id": "34" * 16},
        "contribution": {
            "ready": {"action": "ready", "route": 2, "off": True, "grant_id": "45" * 16, "owner_revision": 3,
                      "manifest_sha256": "65" * 32, "ciphertext_sha256": "87" * 32},
            "writing": {"state": "writing", "committed_bytes": "1048576", "writer_epoch": "3", "owner_revision": 3},
            "release": {"action": "release", "writer_epoch": "3"},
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
        print("0009, 000A, direct return and contribution, B1 capability, writes and ACK, RADIO_STATUS, marked PREPARE, descriptor, index and three range responses passed.")
