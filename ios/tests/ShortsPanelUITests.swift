import XCTest

final class ShortsPanelUITests: XCTestCase {
    @MainActor
    func testRepeatedShortsEntryAndDisclosure() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        @MainActor func button(_ identifier: String) -> XCUIElement {
            let item = app.buttons[identifier]
            XCTAssertTrue(item.waitForExistence(timeout: 25), "Missing " + identifier)
            XCTAssertTrue(item.isHittable, "Not hittable: " + identifier)
            return item
        }

        for _ in 0..<2 {
            let tab = button("tab.SHORTS")
            let originalX = tab.frame.midX
            tab.tap()
            let sections = button("shorts.sections")
            XCTAssertLessThan(sections.frame.midX, originalX - 35)
            XCTAssertTrue(button("shorts.search").isHittable)
            sections.tap()
            let expanded = button("tab.SHORTS")
            XCTAssertEqual(expanded.frame.midX,originalX,accuracy:6)
            expanded.tap()
            button("shorts.sections").tap()
            button("tab.HOME").tap()
            let selected = NSPredicate(format:"selected == true")
            let home = XCTNSPredicateExpectation(predicate:selected,object:button("tab.HOME"))
            XCTAssertEqual(XCTWaiter.wait(for:[home],timeout:10),.completed)
        }
    }
}
