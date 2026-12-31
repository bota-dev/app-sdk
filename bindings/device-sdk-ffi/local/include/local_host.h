#ifndef BOTA_LOCAL_HOST_H
#define BOTA_LOCAL_HOST_H
#include <stdint.h>
#include <stddef.h>

// Private qualification build only. No v1 ABI or distributed header changes.
// All slices and callbacks are borrowed for the synchronous call. A host owns
// one exclusive, fresh connection and must join its teardown on every return.
typedef struct { const uint8_t *data; size_t len; } LMBytes;
// Return a byte count, -1 for failure or -2 for an absent optional read.
// 0..4 read security, serial, alias, pairing, discovery. 5 check, 6 subscribe,
// 7 write, 8 indication, 9 OS entropy, 10 prompt, 11 wait, 12 retire.
// 13 delivers verified catalog entries. 14 returns the serial.
// For intent 8 only, 16 gives one diagnostic reason (1..4) before 14.
// No owner session, proof of live key possession or secure-store access.
// 17 returns authenticated binding ID (16 bytes) and features (u16 LE)
// for intents 1..4 only. Treat both as scoped to this installation.
// 15 delivers a verified terminal outcome after the exact slot is retired.
typedef int32_t (*LMIO)(void *, uint8_t, uint64_t, LMBytes, uint8_t *, size_t);
// Separate protected-store port. Read if replacement is empty, otherwise CAS.
// CAS returns 1 on success, 0 on conflict or -1 on error. Never retain slices.
typedef int32_t (*LMSlot)(void *, LMBytes, LMBytes, LMBytes, uint8_t *, size_t);
typedef struct {
    void *context;
    uint64_t (*now)(void *);
    LMIO io;
    LMSlot slot;
    // 0..4 serial, SKU, root, denied hashes, commands. Copy at most capacity
    // bytes into the supplied buffer. Field 5 is the original binding ID (16
    // bytes) for intents 5..7. Field 6 is the original action (1 or 2) for
    // receipt-only intent 7. Return the actual length or -1.
    int32_t (*profile)(void *, uint8_t, uint8_t *, size_t capacity);
    uint64_t trusted_time;
    uint16_t limit;
    uint8_t intent;
    // Only on a separately qualified board. 5 revoke, 6 erase, 7 query only.
    uint8_t submit, query;
    uint16_t capability;
} LMCall;
// 0 succeeds. Other values are SDK error codes. Discard outputs on failure.
uint32_t bota_local_qualify_retirement(const LMCall *);
#endif
