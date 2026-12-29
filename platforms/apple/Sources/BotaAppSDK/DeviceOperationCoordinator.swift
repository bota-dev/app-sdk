import Foundation

actor DeviceOperationCoordinator {
    private var owner: UUID?
    private var control: UUID?
    private var live = false
    private var quarantined: (DeviceConnectionRegistry, UUID)?

    func quarantine(_ connection: DeviceConnectionRegistry, generation: UUID) {
        quarantined = (connection, generation)
    }

    func begin(_ id: UUID, operation: BotaOperation, allowRecordingControl: Bool = false, recordingControl: Bool = false) async throws {
        if let (connection, generation) = quarantined, await connection.ownsGeneration(generation) {
            throw BotaSDKError(code: .uploadOwnershipUnknown, operation: operation, retryable: false,
                               detail: "Transfer cleanup incomplete. Disconnect Bluetooth before retrying.")
        }
        if owner != nil, live, recordingControl, control == nil { control = id; return }
        guard owner == nil, control == nil else {
            throw BotaSDKError(
                code: .operationInProgress,
                operation: operation,
                retryable: false,
                detail: "another device operation is already active"
            )
        }
        owner = id; live = allowRecordingControl
    }

    func end(_ id: UUID) {
        if control == id { control = nil }
        if owner == id { owner = nil; live = false }
    }
}
