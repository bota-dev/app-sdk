"""Offline arithmetic examples for SoftAP 0.5. Assume signature and scope checks have passed.
Run with Python 3. Pass the optional synthetic JSON to compare the five operation frames.
These examples neither authorize an operation nor model a production device.
"""
import json
import struct
import sys
from pathlib import Path

U64 = (1 << 64) - 1
I = 1_800_000_000
N2 = 55


def deadlines(issued=I, control_issued=I, control_expiry=I+300,
              cloud=I+870, recording=I+3942, expires=I+3942, kind1=I+3942,
              n2=N2, ready=N2+285, initial_ap=N2+300, physical=U64):
    if any(type(value) is not int or not 0 <= value <= U64 for value in locals().values()):
        return None
    if not 0 < issued <= U64 - 7200 or issued != control_issued or control_expiry != issued + 300:
        return None
    if not issued < cloud <= recording == kind1 or expires != min(issued + 7200, recording):
        return None
    ttl = expires - issued
    if n2 > U64 - max(300, ttl) or min(ready, initial_ap, physical) <= n2:
        return None
    end = min(n2 + ttl, physical)
    admission = min(end, n2 + min(300, cloud - issued), ready, initial_ap)
    return admission, end


def left(elapsed, committed=True, utc=None, authenticated=False, fresh=False,
         continuous=True, idle=0, previous_limit=U64, **fields):
    # The sample uses seconds since N2. Real monotonic clocks also track subsecond time.
    times = deadlines(**fields)
    if not times or not continuous or elapsed < 0 or (committed and idle >= 60):
        return 0
    now = fields.get('n2', N2) + elapsed
    end = min(times[int(committed)], previous_limit)
    if utc is not None and authenticated and fresh:
        issued = fields.get('issued', I)
        signed_end = fields.get('expires', I+3942)
        if not committed:
            signed_end = min(signed_end, issued+300, fields.get('cloud', I+870))
        if not issued <= utc < signed_end:
            return 0
        end = min(end, now + (signed_end-utc))
    return max(0, end-now)


def verify_times():
    trusted = dict(authenticated=True, fresh=True)
    examples = [
        ('no trusted UTC', 42, {}, 3900),
        ('plausible phone UTC alone', 42, dict(utc=1_700_000_000), 3900),
        ('stale signed time', 42, dict(utc=I+4000, authenticated=True), 3900),
        ('UTC before issue', 42, dict(utc=I-1, **trusted), 0),
        ('UTC at issue', 42, dict(utc=I, **trusted), 3900),
        ('UTC at admission cloud cutoff', 42, dict(committed=False, cloud=I+70, utc=I+70, **trusted), 0),
        ('UTC at cloud cutoff after commit', 870, dict(utc=I+870, **trusted), 3072),
        ('UTC narrows deadline', 42, dict(utc=I+3941, **trusted), 1),
        ('UTC equality', 42, dict(utc=I+3942, **trusted), 0),
        ('lost UTC retains tighter cutoff', 43, dict(previous_limit=N2+43), 0),
        ('UTC rollback cannot extend', 43, dict(utc=I+1, previous_limit=N2+44, **trusted), 1),
        ('untrusted after discontinuity', 43, dict(continuous=False), 0),
        ('invalid monotonic sample', -1, {}, 0),
        ('N2 missing', 42, dict(n2=None), 0),
        ('control and handover issue mismatch', 42, dict(control_issued=I-1, control_expiry=I+299), 0),
        ('wrong kind 7 duration', 42, dict(control_expiry=I+301), 0),
        ('wrong kind 1 bound', 42, dict(kind1=I+4000), 0),
        ('cloud not live when issued', 42, dict(cloud=I), 0),
        ('cloud exceeds recording', 42, dict(cloud=I+3943), 0),
        ('expired recording', 42, dict(recording=I, expires=I, kind1=I), 0),
        ('old 300 s grant with longer kind 1', 42, dict(expires=I+300), 0),
        ('two-hour cap', 42, dict(recording=I+8000, kind1=I+8000, expires=I+7200), 7158),
        ('over two hours', 42, dict(recording=I+8000, kind1=I+8000, expires=I+7201), 0),
        ('timestamp overflow', 42, dict(issued=U64-500, control_issued=U64-500, control_expiry=U64-200,
                                      cloud=U64-100, recording=U64, kind1=U64, expires=U64), 0),
        ('monotonic overflow', 42, dict(n2=U64-500, ready=U64, initial_ap=U64), 0),
        ('short recording', 42, dict(cloud=I+90, recording=I+90, expires=I+90, kind1=I+90), 48),
        ('uncommitted at 240', 240, dict(committed=False), 45),
        ('uncommitted at 270', 270, dict(committed=False), 15),
        ('admission READY equality', 285, dict(committed=False), 0),
        ('admission kind 7 equality', 300, dict(committed=False, ready=N2+400, initial_ap=N2+400), 0),
        ('admission cloud equality', 90, dict(committed=False, cloud=I+90), 0),
        ('committed beyond shorter cloud lease', 91, dict(cloud=I+90), 3851),
        ('unrelated physical limit', 399, dict(physical=N2+400), 1),
        ('physical equality', 400, dict(physical=N2+400), 0),
        ('idle 59', 400, dict(idle=59), 3542),
        ('idle 60', 400, dict(idle=60), 0),
        ('idle 61', 400, dict(idle=61), 0),
        ('offline expiry with earlier UTC', 3942, dict(utc=I+300, **trusted), 0),
    ]
    for t in (240, 270, 285, 300, 301, 869, 870, 871, 1200, 3912, 3941, 3942, 3943):
        examples.append(('committed at +' + str(t), t, {}, max(0, 3942-t)))
    for name, elapsed, args, expected in examples:
        actual = left(elapsed, **args)
        assert actual == expected, (name, expected, actual)
    # Each new observation can only tighten the post-commit deadline.
    def budget(now, grant, observations):
        limit = min([grant] + [sent + remaining for sent, remaining in observations])
        return max(0, limit - now - 30)
    assert budget(42, 3942, [(42, 3900)]) == 3870
    assert budget(45, 3942, [(42, 3900)]) == 3867
    assert budget(871, 3942, [(42, 3900), (870, 3072)]) == 3041
    assert budget(871, 3942, [(42, 3900), (870, 500), (871, 3000)]) == 469
    assert budget(3912, 3942, [(42, 3900)]) == 0
    assert budget(42, 60, [(42, 18)]) == 0
    print(len(examples), 'phase and clock examples and 6 SDK budget examples passed.')


def verify_operations(path):
    fixture = json.loads(path.read_text())
    data = bytes.fromhex(fixture['payload_hex'])
    assert struct.unpack_from('>4Q', data) == (I, I+3942, I+870, I+3942)
    for op, name in enumerate(('takeover', 'status', 'finish', 'stop', 'close'), 1):
        record = fixture['operations'][name]
        request = bytes.fromhex(record['request_hex'])
        response = bytes.fromhex(record['response_hex'])
        elapsed = fixture['elapsed_since_n2_seconds'][name]
        assert record['method'] == 'POST' and record['path'] == '/v1/local-wifi/' + name
        assert request[:4] == bytes((1, op, 0, 0)) and response[:48] == request[:48]
        if op == 1:
            assert left(elapsed, committed=False) > 0
        assert struct.unpack_from('<I', response, 52)[0] == (left(elapsed) if op < 4 else 0)
    print('Five operation headers and phase-specific remaining times passed.')


if __name__ == '__main__':
    if not __debug__:
        raise SystemExit('Run without Python optimization so assertions are enabled.')
    verify_times()
    fixture_path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name('handover-v1.synthetic.json')
    if len(sys.argv) > 1 or fixture_path.exists():
        verify_operations(fixture_path)
