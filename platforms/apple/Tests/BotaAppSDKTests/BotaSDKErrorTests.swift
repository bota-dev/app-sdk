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

    func testFactoryResetStatusSurvivesTheNativeDecoderAndNSErrorBridge() throws {
        let mapper = try CoreModelMapper()
        for status: UInt8 in [1, 5, 6, 7] {
            for count in 1...4 {
                let bytes = Data([status] + Array(repeating: UInt8(0), count: count - 1))
                XCTAssertThrowsError(try mapper.parseFactoryResetResult(bytes)) { error in
                    let ns = error as NSError
                    XCTAssertEqual(ns.code, status == 5 ? 22 : 17)
                    XCTAssertEqual(ns.userInfo["botaErrorCode"] as? String, status == 5 ? "device_busy" : "protocol_rejected")
                    XCTAssertEqual(ns.userInfo["botaOperation"] as? String, "factory_reset")
                    XCTAssertEqual(ns.userInfo["retryable"] as? Bool, false)
                    XCTAssertEqual(ns.userInfo["protocolStatus"] as? UInt16, UInt16(status))
                }
            }
        }
        for bytes in [Data(), Data([0]), Data([0, 1]), Data([0, 1, 2, 3])] {
            XCTAssertThrowsError(try mapper.parseFactoryResetResult(bytes)) { error in
                XCTAssertEqual((error as? BotaSDKError)?.code, .protocolRejected)
                XCTAssertNil((error as NSError).userInfo["protocolStatus"])
            }
        }
        XCTAssertEqual(try mapper.parseFactoryResetResult(Data([0, 0x34, 0x12])).deletedRecordingCount, 0x1234)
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
