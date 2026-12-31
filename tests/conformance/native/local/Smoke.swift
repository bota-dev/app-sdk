import Foundation

@main
struct LocalSmoke {
    static func main() async throws {
        if let path = ProcessInfo.processInfo.environment["BOTA_TEST_FACTORY_DIR"] {
            try await LocalBoardChecks.run(directory: path)
            print("PASS: Apple host and transient factory issuer")
            return
        }
        try await LocalBLEChecks.run()
        print("PASS: exclusive connection, stale callbacks, ATT, disconnect and cancellation")
        try await LocalSlotChecks.run()
        print("PASS: installation isolation, protected slot CAS and reopen with fake Keychain")
        try await LocalHostChecks.run()
        print("PASS: Swift and Rust native host, rejected certificate, unauthorized catalog and cancellation")
    }
}
