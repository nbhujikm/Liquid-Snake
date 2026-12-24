import XCTest
import UIKit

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

        @MainActor func capture(_ name: String) {
            let screenshot = XCUIScreen.main.screenshot().image
            guard let image = screenshot.cgImage else { return }
            let height = ceil(180 * CGFloat(image.width) / app.frame.width)
            let rect = CGRect(x:0,y:CGFloat(image.height)-height,width:CGFloat(image.width),height:height)
            guard let strip = image.cropping(to:rect) else { return }
            let attachment = XCTAttachment(image:UIImage(cgImage:strip),quality:.original)
            attachment.name = "Panel-" + name
            attachment.lifetime = .keepAlways
            add(attachment)
        }

        for pass in 0..<2 {
            let tab = button("tab.SHORTS")
            let originalX = tab.frame.midX
            if pass == 0 { capture("normal") }
            tab.tap()
            let sections = button("shorts.sections")
            XCTAssertLessThan(sections.frame.midX, originalX - 35)
            XCTAssertTrue(button("shorts.search").isHittable)
            let author = app.buttons["shorts.author"]
            XCTAssertTrue(author.waitForExistence(timeout:5))
            XCTAssertEqual(author.frame.midY,sections.frame.midY,accuracy:18)
            if pass == 0 { capture("compact") }
            sections.tap()
            let expanded = button("tab.SHORTS")
            XCTAssertEqual(expanded.frame.midX,originalX,accuracy:6)
            XCTAssertLessThan(author.frame.midY,expanded.frame.midY - 36)
            if pass == 0 { capture("expanded") }
            if pass == 0 {
                expanded.tap()
            } else {
                // No wait for a playing item, thumbnail or first video frame.
                let from = app.coordinate(withNormalizedOffset:CGVector(dx:0.30,dy:0.66))
                let to = app.coordinate(withNormalizedOffset:CGVector(dx:0.30,dy:0.30))
                from.press(forDuration:0.05,thenDragTo:to)
            }
            let folded = button("shorts.sections")
            XCTAssertEqual(author.frame.midY,folded.frame.midY,accuracy:18)
            folded.tap()
            button("tab.HOME").tap()
            let selected = NSPredicate(format:"selected == true")
            let home = XCTNSPredicateExpectation(predicate:selected,object:button("tab.HOME"))
            XCTAssertEqual(XCTWaiter.wait(for:[home],timeout:10),.completed)
            XCTAssertFalse(author.exists)
            XCTAssertFalse(app.buttons["shorts.sections"].exists)
        }
    }
}
