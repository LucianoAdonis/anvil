import AppKit
import XCTest

// Drive the two public controls in the running, unmodified release. Never launch
// the new version here. It must appear on its own after the installer runs.
final class UpgradeTests: XCTestCase {
    @MainActor
    func testRestart() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        let path = try XCTUnwrap(env["ANVIL_TEST_APP"])
        let version = try XCTUnwrap(env["ANVIL_TEST_VERSION"])
        let url = URL(fileURLWithPath: path).resolvingSymlinksInPath()
        func running() -> NSRunningApplication? {
            NSRunningApplication.runningApplications(withBundleIdentifier: "io.github.lucianoadonis.anvil")
                .first { $0.bundleURL?.resolvingSymlinksInPath().path == url.path }
        }
        let initial = try XCTUnwrap(running()).processIdentifier
        let app = XCUIApplication(url: url)
        XCTAssertNotEqual(app.state, .notRunning)
        let skip = app.buttons["Skip the guide"].firstMatch
        if skip.waitForExistence(timeout: 8) { skip.click() }
        let ready = app.buttons["Update ready: \(version)"].firstMatch
        XCTAssertTrue(ready.waitForExistence(timeout: 45), app.debugDescription)
        ready.click()
        let install = app.buttons["Install \(version) and restart"].firstMatch
        XCTAssertTrue(install.waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(install.isEnabled)
        print("Invoking Install \(version) and restart in process \(initial)")
        install.click()

        let deadline = Date().addingTimeInterval(60)
        while Date() < deadline {
            if let current = running(), current.processIdentifier != initial {
                let next = XCUIApplication(url: url)
                XCTAssertTrue(next.buttons[version].firstMatch.waitForExistence(timeout: 40), next.debugDescription)
                // Capture only Anvil, before any interaction with the new window.
                let screenshot = next.windows.firstMatch.screenshot()
                let capture = XCTAttachment(data: screenshot.pngRepresentation, uniformTypeIdentifier: "public.png")
                capture.name = "Anvil-after-upgrade"
                capture.lifetime = .keepAlways
                add(capture)
                print("Verified \(version) in restarted window, process \(current.processIdentifier)")
                return
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        }
        XCTFail("No new Anvil process at the original application path")
    }
}
