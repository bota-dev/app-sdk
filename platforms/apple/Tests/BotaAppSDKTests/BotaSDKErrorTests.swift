import Foundation
import XCTest

@testable import BotaAppSDK

final class BotaSDKErrorTests: XCTestCase {
    func testReconnectFailureSurvivesNSErrorBridge() {
        let failure = BotaSDKError(
            code: .deviceNotFound, operation: .reconnect, retryable: true,
            detail: "device was not found during the scan"
        )
        let bridged = failure as NSError

        XCTAssertEqual(bridged.domain, "BotaAppSDK.BotaSDKError")
        XCTAssertEqual(bridged.code, 10)
        XCTAssertEqual(bridged.localizedDescription, failure.detail)
        XCTAssertEqual(failure.errorDescription, failure.detail)
        XCTAssertEqual(bridged.userInfo["botaErrorCode"] as? String, "device_not_found")
        XCTAssertEqual(bridged.userInfo["botaOperation"] as? String, "reconnect")
        XCTAssertEqual(bridged.userInfo["retryable"] as? Bool, true)
        XCTAssertNil(bridged.userInfo["protocolStatus"])
    }

    func testAllCoreErrorCodesRetainTheirNumericIdentity() {
        for raw: UInt32 in 1...22 {
            let failure = BotaSDKError(
                code: BotaSDKError.code(raw), operation: .connect, retryable: false,
                detail: "connection failed"
            )
            XCTAssertEqual((failure as NSError).code, Int(raw))
        }
    }

    func testRawFactoryResetDecoderPreservesFieldsAndTruncationErrors() throws {
        let mapper = try CoreModelMapper()
        for status: UInt8 in [0, 1, 5, 0x81] {
            for bytes in [Data([status, 0x34, 0x12]), Data([status, 0x34, 0x12, 9])] {
                let fields = try mapper.parseFactoryResetResult(bytes)
                XCTAssertEqual(fields.resultCode, status)
                XCTAssertEqual(fields.deletedRecordingCount, 0x1234)
            }
        }
        for bytes in [Data(), Data([1]), Data([5, 0])] {
            XCTAssertThrowsError(try mapper.parseFactoryResetResult(bytes)) { error in
                XCTAssertEqual((error as? BotaSDKError)?.code, .truncatedPacket)
                XCTAssertEqual((error as? BotaSDKError)?.operation, .decode)
                XCTAssertNil((error as NSError).userInfo["protocolStatus"])
            }
        }
    }

    func testProtocolFailureRetainsStatusAndRetryPolicy() {
        let failure = BotaSDKError(
            code: .protocolRejected, operation: .provision, retryable: false,
            protocolStatus: 0x14, detail: "device rejected provisioning"
        )
        let bridged = failure as NSError

        XCTAssertEqual(bridged.userInfo["botaErrorCode"] as? String, "protocol_rejected")
        XCTAssertEqual(bridged.userInfo["botaOperation"] as? String, "provision")
        XCTAssertEqual(bridged.userInfo["retryable"] as? Bool, false)
        XCTAssertEqual(bridged.userInfo["protocolStatus"] as? UInt16, 0x14)
    }

    func testUnknownErrorAndEmptyDetailHaveUsableBridgeMetadata() {
        let failure = BotaSDKError(
            code: .unknown(4_000), operation: .unknown(90), retryable: false,
            detail: ""
        )
        let bridged = failure as NSError

        XCTAssertEqual(bridged.code, 4_000)
        XCTAssertEqual(bridged.userInfo["botaErrorCode"] as? String, "unknown")
        XCTAssertEqual(bridged.userInfo["botaOperation"] as? String, "unknown")
        XCTAssertEqual(bridged.localizedDescription, "unknown during unknown")
    }

    func testReadStatusErrorUsesNativeOperationName() {
        let failure = BotaSDKError(
            code: .notConnected, operation: .readStatus, retryable: true, detail: ""
        )
        let bridged = failure as NSError

        XCTAssertEqual(bridged.code, 14)
        XCTAssertEqual(bridged.userInfo["botaOperation"] as? String, "read_status")
        XCTAssertEqual(bridged.localizedDescription, "not_connected during read_status")
    }
}
