import XCTest
import UIKit

final class ShortsPanelUITests: XCTestCase {
    @MainActor
    func testLocalMP4Seeks() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments += ["-local-seek-check"]
        app.launch()
        let summary = app.staticTexts["seek.summary"]
        XCTAssertTrue(summary.waitForExistence(timeout:120))
        let values = summary.label
        print("Local seek median/p95 in ms\n" + values)
        let report = XCTAttachment(string:values)
        report.name = "Seek-MP4"
        report.lifetime = .keepAlways
        add(report)
        XCTAssertTrue(values.contains("adapter n=20 "),values)
        XCTAssertTrue(values.contains("replies=1 paused"),values)
    }

    @MainActor
    func testInstalledEmulatorKeepsLiveSettingsAndCloses() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-home-pages"]
        app.launch()
        let settings = app.buttons["tab.SETTINGS"]
        XCTAssertTrue(settings.waitForExistence(timeout:25))
        settings.tap()
        let open = app.buttons["settings.emulator"]
        XCTAssertTrue(open.waitForExistence(timeout:8))
        if !open.isHittable { app.swipeUp() }
        open.tap()
        let close = app.buttons["emulator.exit"]
        XCTAssertTrue(close.waitForExistence(timeout:10))
        let notifications = app.buttons["home.notifications"]
        XCTAssertTrue(notifications.waitForExistence(timeout:12))
        notifications.tap()
        let back = app.buttons["notifications.back"]
        XCTAssertTrue(back.waitForExistence(timeout:8))
        back.tap()
        app.buttons["tab.SHORTS"].tap()
        let tap = app.buttons["shorts.tapToPause"]
        XCTAssertTrue(tap.waitForExistence(timeout:15))
        app.coordinate(withNormalizedOffset:CGVector(dx:0.5,dy:0.46)).tap()
        XCTAssertTrue(app.buttons["player.RESUME"].waitForExistence(timeout:8))
        close.tap()
        XCTAssertTrue(open.waitForExistence(timeout:8))
        XCTAssertTrue(settings.isSelected)
        XCTAssertFalse(close.exists)
    }

    @MainActor
    func testChannelTabsDockBelowToolbarAfterLongScroll() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-home-pages"]
        app.launch()
        let settings = app.buttons["tab.SETTINGS"]
        XCTAssertTrue(settings.waitForExistence(timeout:25))
        settings.tap()
        let demo = app.buttons["settings.emulator"]
        XCTAssertTrue(demo.waitForExistence(timeout:8))
        if !demo.isHittable { app.swipeUp() }
        demo.tap()
        let author = app.buttons.matching(NSPredicate(format:"label CONTAINS %@", "Демо-студия")).firstMatch
        XCTAssertTrue(author.waitForExistence(timeout:14))
        author.tap()
        let back = app.buttons["hierarchy.back"]
        let videos = app.buttons["Видео"].firstMatch
        let avatar = app.descendants(matching:.any)["channel.avatar"].firstMatch
        XCTAssertTrue(back.waitForExistence(timeout:8))
        XCTAssertTrue(videos.waitForExistence(timeout:8))
        XCTAssertTrue(avatar.waitForExistence(timeout:8))
        let expanded = videos.frame.midY
        XCTAssertGreaterThan(expanded,back.frame.maxY+100)
        app.swipeUp()
        XCTAssertEqual(avatar.frame.midX,app.frame.midX,accuracy:3)
        XCTAssertEqual(avatar.frame.midY,back.frame.midY,accuracy:3)
        XCTAssertEqual(videos.frame.midY,back.frame.midY+51,accuracy:3)
        app.swipeUp()
        XCTAssertEqual(videos.frame.midY,back.frame.midY+51,accuracy:3)
        for _ in 0..<5 {
            if abs(videos.frame.midY-expanded) < 3 { break }
            app.swipeDown()
        }
        XCTAssertEqual(videos.frame.midY,expanded,accuracy:3)
    }

    @MainActor
    func testClearJournalCanCancelConfirmAndReopenWithoutDismissingSheet() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-home-pages"]
        app.launch()
        let settings = app.buttons["tab.SETTINGS"]
        XCTAssertTrue(settings.waitForExistence(timeout:25))
        settings.tap()
        let diagnostics = app.buttons["settings.diagnostics"]
        for _ in 0..<5 {
            if diagnostics.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(diagnostics.isHittable)
        diagnostics.tap()
        let clear = app.buttons["diagnostics.clear"]
        XCTAssertTrue(clear.waitForExistence(timeout:8))
        let first = app.staticTexts.matching(NSPredicate(format:"label BEGINSWITH %@", "#")).firstMatch
        XCTAssertTrue(first.waitForExistence(timeout:8))
        let original = app.staticTexts[first.label]
        let dialog = app.alerts["Удалить журналы всех сеансов?"]
        clear.tap()
        XCTAssertTrue(dialog.waitForExistence(timeout:5))
        XCTAssertEqual(app.alerts.count,1)
        dialog.buttons["Отмена"].tap()
        XCTAssertTrue(original.exists)
        clear.tap()
        XCTAssertTrue(dialog.waitForExistence(timeout:5))
        dialog.buttons["Удалить"].tap()
        expectation(for:NSPredicate(format:"exists == false"),evaluatedWith:original)
        waitForExpectations(timeout:8)
        XCTAssertTrue(first.waitForExistence(timeout:8))
        XCTAssertTrue(clear.isHittable)
        clear.tap()
        XCTAssertTrue(dialog.waitForExistence(timeout:5))
        dialog.buttons["Отмена"].tap()
        app.buttons["Закрыть"].firstMatch.tap()
        XCTAssertTrue(diagnostics.waitForExistence(timeout:8))
        XCTAssertTrue(settings.isSelected)
    }

    @MainActor
    func testEmptyPlaylistKeepsWatchAndShowsOneNonBlockingFailure() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-home-pages","-playlist-check","-empty-playlist"]
        app.launch()
        let card = app.buttons["Test playlist"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout:25))
        for _ in 0..<2 {
            card.tap()
            let copy = app.buttons["failure.copy"]
            XCTAssertTrue(copy.waitForExistence(timeout:12))
            XCTAssertEqual(app.alerts.count,0)
            XCTAssertTrue(app.staticTexts["Ошибка воспроизведения"].exists)
            XCTAssertEqual(app.buttons.matching(identifier:"failure.close").count,1)
            let back = app.buttons["watch.back"]
            XCTAssertTrue(back.isHittable)
            copy.tap()
            XCTAssertEqual(copy.label,"Скопировано")
            // The surrounding WATCH remains usable before the card is dismissed.
            back.tap()
            XCTAssertTrue(app.buttons["failure.close"].isHittable)
            app.buttons["failure.close"].tap()
            expectation(for:NSPredicate(format:"hittable == true"),evaluatedWith:card)
            waitForExpectations(timeout:8)
            XCTAssertFalse(app.buttons["watch.playlist"].exists)
            XCTAssertEqual(app.alerts.count,0)
        }
    }

    @MainActor
    func testFailedNextRestoresExpandedPlaylist() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-home-pages","-playlist-check","-fail-second-track"]
        app.launch()
        let card = app.buttons["Test playlist"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout:25))
        card.tap()
        let header = app.buttons["watch.playlist"]
        XCTAssertTrue(header.waitForExistence(timeout:12))
        header.tap()
        let second = app.buttons["watch.playlist.item.1"]
        XCTAssertTrue(second.waitForExistence(timeout:5))
        second.tap()
        XCTAssertTrue(app.buttons["failure.copy"].waitForExistence(timeout:12))
        XCTAssertEqual(app.alerts.count,0)
        app.buttons["failure.close"].tap()
        expectation(for:NSPredicate(format:"enabled == true"),evaluatedWith:second)
        waitForExpectations(timeout:8)
        XCTAssertTrue(app.buttons["watch.playlist.item.0"].isSelected)
        XCTAssertFalse(second.isSelected)
    }

    @MainActor
    func testPlaylistExpandsAndChangesTrackAlongsideRecommendations() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-home-pages","-playlist-check"]
        app.launch()
        let card = app.buttons["Test playlist"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout:25))
        card.tap()
        let header = app.buttons["watch.playlist"]
        let second = app.buttons["watch.playlist.item.1"]
        XCTAssertTrue(header.waitForExistence(timeout:12))
        XCTAssertFalse(second.exists)
        header.tap()
        XCTAssertTrue(second.waitForExistence(timeout:5))
        second.tap()
        let selected = NSPredicate(format:"selected == true")
        expectation(for:selected,evaluatedWith:second)
        waitForExpectations(timeout:12)
        header.tap()
        XCTAssertTrue(app.buttons["Context suggestion"].firstMatch.waitForExistence(timeout:8))
    }

    func testDemoWatchDiscussionSlidesBackToSameVideo() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-home-pages"]
        app.launch()
        let settings = app.buttons["tab.SETTINGS"]
        XCTAssertTrue(settings.waitForExistence(timeout:25))
        settings.tap()
        let demo = app.buttons["settings.emulator"]
        XCTAssertTrue(demo.waitForExistence(timeout:8))
        if !demo.isHittable { app.swipeUp() }
        demo.tap()
        let video = app.buttons.matching(NSPredicate(format:"label CONTAINS %@", "Над облаками")).firstMatch
        XCTAssertTrue(video.waitForExistence(timeout:14))
        video.tap()
        let comments = app.buttons["watch.comments"]
        XCTAssertTrue(comments.waitForExistence(timeout:14))
        if !comments.isHittable { app.swipeUp() }
        comments.tap()
        let close = app.buttons["reader.close"]
        XCTAssertTrue(close.waitForExistence(timeout:10))
        XCTAssertGreaterThan(close.frame.midY,app.frame.height*0.20)
        let capture = XCTAttachment(screenshot:XCUIScreen.main.screenshot())
        capture.name = "Watch-comments"
        capture.lifetime = .keepAlways
        add(capture)
        close.tap()
        XCTAssertTrue(comments.waitForExistence(timeout:8))
        XCTAssertTrue(comments.isHittable)
        XCTAssertFalse(close.exists)
        XCTAssertTrue(app.buttons["watch.description"].exists)
    }

    @MainActor
    func testShortPauseAndStablePlayerPreferences() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments += ["-active-short","-shorts.placement","1","-shorts.transition","B"]
        app.launch()
        let shorts = app.buttons["tab.SHORTS"]
        XCTAssertTrue(shorts.waitForExistence(timeout:25))
        shorts.tap()
        let pause = app.buttons["shorts.tapToPause"]
        XCTAssertTrue(pause.waitForExistence(timeout:10))
        XCTAssertFalse(app.buttons["player.PAUSE"].exists)
        app.coordinate(withNormalizedOffset:CGVector(dx:0.5,dy:0.46)).tap()
        let play = app.buttons["player.RESUME"]
        XCTAssertTrue(play.waitForExistence(timeout:6))
        play.tap()
        XCTAssertTrue(pause.waitForExistence(timeout:6))
        app.buttons["player.settings"].tap()
        let speed = app.descendants(matching:.any).matching(NSPredicate(format:"label BEGINSWITH %@", "Скорость")).firstMatch
        XCTAssertTrue(speed.waitForExistence(timeout:10))
        Thread.sleep(forTimeInterval:30)
        XCTAssertTrue(speed.isHittable)
        speed.tap()
        let choice = app.buttons["1.5×"]
        XCTAssertTrue(choice.waitForExistence(timeout:8))
        Thread.sleep(forTimeInterval:30)
        XCTAssertTrue(choice.isHittable)
        choice.tap()
        XCTAssertTrue(choice.waitForNonExistence(timeout:5))
        XCTAssertTrue(app.buttons["player.settings"].waitForExistence(timeout:5))
        XCTAssertTrue(app.buttons["shorts.author"].waitForExistence(timeout:8))
    }

    @MainActor
    func testDescriptionHidesSideButtonsAndActions() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-active-short","-shorts.placement","1"]
        app.launch()
        let tab = app.buttons["tab.SHORTS"]
        XCTAssertTrue(tab.waitForExistence(timeout:25))
        tab.tap()
        let author = app.buttons["shorts.author"]
        let controls = ["tab.SHORTS","tab.SEARCH","shorts.like","shorts.comments"]
        XCTAssertTrue(author.waitForExistence(timeout:10))
        for id in controls { XCTAssertTrue(app.buttons[id].waitForExistence(timeout:5),id) }
        author.tap()
        let title = app.staticTexts["shorts.description.title"]
        XCTAssertTrue(title.waitForExistence(timeout:5))
        XCTAssertTrue(app.frame.contains(title.frame))
        for id in controls { XCTAssertTrue(app.buttons[id].waitForNonExistence(timeout:5),id) }
        app.buttons["reader.close"].tap()
        XCTAssertTrue(title.waitForNonExistence(timeout:5))
        for id in controls { XCTAssertTrue(app.buttons[id].waitForExistence(timeout:5),id) }
    }

    @MainActor
    func testNativeSearchWithAccessoryInAllPlacements() {
        continueAfterFailure = false
        let app = XCUIApplication()
        for placement in ["1","2","3"] {
            app.launchArguments = ["-active-short","-shorts.placement",placement]
            app.launch()
            let tab = app.buttons["tab.SHORTS"]
            XCTAssertTrue(tab.waitForExistence(timeout:25))
            tab.tap()
            let author = app.buttons["shorts.author"]
            XCTAssertTrue(author.waitForExistence(timeout:10))
            XCTAssertTrue(app.buttons["shorts.tapToPause"].waitForExistence(timeout:10))
            XCTAssertEqual(app.buttons.matching(identifier:"tab.SHORTS").count,1)
            XCTAssertTrue(tab.isSelected)
            XCTAssertFalse(app.buttons["tab.HOME"].exists)
            XCTAssertFalse(app.buttons["shorts.sections"].exists)
            let search = app.buttons["tab.SEARCH"]
            XCTAssertTrue(search.isHittable)
            XCTAssertFalse(author.frame.intersects(search.frame))
            search.tap()
            XCTAssertTrue(app.textFields["search.input"].waitForExistence(timeout:10))
            XCTAssertTrue(author.waitForNonExistence(timeout:5))
            XCTAssertEqual(app.buttons.matching(identifier:"tab.SHORTS").count,1)
            app.terminate()
        }
    }

    @MainActor
    func testHomeNotificationsPushBackAndEdgeGesture() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-home-pages"]
        app.launch()
        let bell = app.buttons["home.notifications"]
        let back = app.buttons["notifications.back"]
        let title = app.staticTexts["notifications.title"]
        let home = app.buttons["tab.HOME"]
        let message = app.staticTexts["notifications.unavailable"]
        let card = app.descendants(matching:.any)
            .matching(NSPredicate(format:"label CONTAINS %@", "Home card 1")).firstMatch
        XCTAssertTrue(card.waitForExistence(timeout:20))
        XCTAssertTrue(bell.waitForExistence(timeout:8))
        XCTAssertGreaterThan(bell.frame.midX,app.frame.width*0.8)
        if app.statusBars.firstMatch.exists {
            XCTAssertGreaterThanOrEqual(bell.frame.minY,app.statusBars.firstMatch.frame.maxY)
        }
        XCTAssertFalse(back.exists)
        let originalY = card.frame.midY
        bell.tap()
        XCTAssertTrue(message.waitForExistence(timeout:8))
        XCTAssertTrue(title.waitForExistence(timeout:5))
        XCTAssertTrue(back.isHittable)
        XCTAssertLessThan(back.frame.midX,app.frame.width*0.2)
        XCTAssertEqual(title.frame.midX,app.frame.midX,accuracy:3)
        XCTAssertFalse(bell.exists)
        XCTAssertTrue(home.isHittable && home.isSelected)
        back.tap()
        XCTAssertTrue(bell.waitForExistence(timeout:8))
        XCTAssertTrue(card.waitForExistence(timeout:5))
        XCTAssertEqual(card.frame.midY,originalY,accuracy:4)
        XCTAssertFalse(title.exists)

        app.swipeUp()
        let homeSection = app.buttons["home.primary"]
        XCTAssertTrue(homeSection.waitForExistence(timeout:8))
        XCTAssertGreaterThan(homeSection.frame.midY,bell.frame.midY)
        let pinnedY = homeSection.frame.midY
        bell.tap()
        XCTAssertTrue(back.waitForExistence(timeout:8))
        let edge = app.coordinate(withNormalizedOffset:CGVector(dx:0.015,dy:0.46))
        let shallow = edge.withOffset(CGVector(dx:26,dy:0))
        edge.press(forDuration:0.08,thenDragTo:shallow)
        XCTAssertTrue(message.exists && back.isHittable)
        let far = app.coordinate(withNormalizedOffset:CGVector(dx:0.78,dy:0.46))
        edge.press(forDuration:0.08,thenDragTo:far)
        XCTAssertTrue(bell.waitForExistence(timeout:8))
        XCTAssertTrue(homeSection.waitForExistence(timeout:5))
        XCTAssertEqual(homeSection.frame.midY,pinnedY,accuracy:3)
        XCTAssertFalse(back.exists)

        bell.tap()
        XCTAssertTrue(message.waitForExistence(timeout:8))
        home.tap()
        XCTAssertTrue(bell.waitForExistence(timeout:8))
        XCTAssertFalse(message.exists)
    }

    @MainActor
    func testPullToRefreshBelongsToTheFeedAndNotItsTopicStrip() {
        let app = XCUIApplication()
        app.launchArguments = ["-home-pages"]
        app.launch()
        let cards = app.descendants(matching:.any)
        let initial = cards.matching(NSPredicate(format:"label CONTAINS %@", "Home card 1")).firstMatch
        let fresh = cards.matching(NSPredicate(format:"label CONTAINS %@", "Home card 21")).firstMatch
        let strip = app.buttons["home.primary"]
        XCTAssertTrue(initial.waitForExistence(timeout:20))
        XCTAssertTrue(strip.waitForExistence(timeout:5))
        let start = strip.coordinate(withNormalizedOffset:CGVector(dx:0.5,dy:0.5))
        start.press(forDuration:0.05,thenDragTo:start.withOffset(CGVector(dx:0,dy:240)))
        XCTAssertFalse(fresh.waitForExistence(timeout:2))
        XCTAssertTrue(initial.exists)
        let list = app.coordinate(withNormalizedOffset:CGVector(dx:0.5,dy:0.4))
        list.press(forDuration:0.05,thenDragTo:list.withOffset(CGVector(dx:0,dy:240)))
        XCTAssertTrue(fresh.waitForExistence(timeout:8))
        XCTAssertFalse(initial.exists)
    }

    @MainActor
    func testDockKeepsItsSizeOnScrollAndSectionChange() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-home-pages"]
        app.launch()
        let card = app.descendants(matching:.any)
            .matching(NSPredicate(format:"label CONTAINS %@", "Home card 1")).firstMatch
        XCTAssertTrue(card.waitForExistence(timeout:20))
        let tabs = app.buttons.matching(NSPredicate(format:"identifier BEGINSWITH %@", "tab."))
        func checkDock() -> CGRect {
            let buttons = tabs.allElementsBoundByIndex
            XCTAssertGreaterThanOrEqual(buttons.count,4)
            var frames = [CGRect]()
            for button in buttons {
                let frame = button.frame
                XCTAssertTrue(button.isHittable)
                XCTAssertFalse(button.label.isEmpty)
                XCTAssertTrue(app.frame.contains(frame))
                XCTAssertGreaterThanOrEqual(frame.width,44)
                XCTAssertGreaterThanOrEqual(frame.height,44)
                XCTAssertFalse(frames.contains { !$0.intersection(frame).isEmpty })
                frames.append(frame)
            }
            return frames.reduce(CGRect.null) { $0.union($1) }
        }
        let expanded = checkDock()
        app.swipeUp()
        let scrolled = checkDock()
        XCTAssertEqual(scrolled.width,expanded.width,accuracy:1)
        XCTAssertEqual(scrolled.height,expanded.height,accuracy:1)
        XCTAssertEqual(scrolled.maxY,expanded.maxY,accuracy:1)
        let settings = app.buttons["tab.SETTINGS"]
        settings.tap()
        let selected = XCTNSPredicateExpectation(predicate:NSPredicate(format:"selected == true"),object:settings)
        wait(for:[selected],timeout:8)
        let restored = checkDock()
        XCTAssertEqual(restored.width,expanded.width,accuracy:1)
        XCTAssertEqual(restored.maxY,expanded.maxY,accuracy:1)
    }

    func testHomeScrollLoadsTwoBatches() {
        let app = XCUIApplication()
        app.launchArguments.append("-home-pages")
        app.launch()
        let cards = app.descendants(matching:.any)
        func card(_ number:Int) -> XCUIElement {
            cards.matching(NSPredicate(format:"label CONTAINS %@", "Home card " + String(number))).firstMatch
        }
        XCTAssertTrue(card(1).waitForExistence(timeout:20))
        for number in [21,41] {
            for _ in 0..<20 {
                if card(number).exists { break }
                app.swipeUp()
            }
            XCTAssertTrue(card(number).waitForExistence(timeout:5))
        }
    }

    @MainActor
    func testSearchFailureCanBeInspectedCopiedAndClosed() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let search = app.buttons["tab.SEARCH"]
        XCTAssertTrue(search.waitForExistence(timeout:20))
        search.tap()
        let field = app.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout:10))
        XCTAssertTrue(app.buttons["search.filter"].exists)
        field.tap()
        field.typeText("draft")
        app.buttons["search.dismiss"].tap()
        XCTAssertTrue(app.buttons["search.filter"].waitForExistence(timeout:5))
        XCTAssertEqual(field.value as? String,"draft")
        field.tap()
        field.typeText("test\n")
        let warning = app.buttons["failure.copy"]
        XCTAssertTrue(warning.waitForExistence(timeout:15))
        XCTAssertEqual(app.alerts.count,0)
        XCTAssertTrue(search.isHittable)
        warning.tap()
        XCTAssertEqual(warning.label,"Скопировано")
        app.buttons["failure.close"].tap()
        XCTAssertTrue(app.textFields["search.input"].waitForExistence(timeout:8))
        XCTAssertTrue(search.isSelected)
        let settings = app.buttons["tab.SETTINGS"]
        settings.tap()
        let diagnostics = app.buttons["settings.diagnostics"]
        for _ in 0..<5 {
            if diagnostics.isHittable { break }
            app.swipeUp()
        }
        diagnostics.tap()
        let last = app.buttons["diagnostics.lastFailure"]
        XCTAssertTrue(last.waitForExistence(timeout:8))
        last.tap()
        let close = app.buttons["Закрыть"].firstMatch
        XCTAssertTrue(close.waitForExistence(timeout:15))
        let error = app.staticTexts.matching(NSPredicate(format:"label CONTAINS %@", "ID ошибки")).firstMatch
        XCTAssertTrue(error.waitForExistence(timeout:5))
        XCTAssertTrue(error.label.contains("-1009"))
        XCTAssertFalse(error.label.contains("HTTP 503"))
        let copy = app.buttons["Скопировать"]
        XCTAssertTrue(copy.waitForExistence(timeout:5))
        copy.tap()
        XCTAssertTrue(app.buttons["Скопировано"].waitForExistence(timeout:5))
        XCTAssertTrue(app.buttons["Выгрузить логи"].exists)
        let details = app.buttons["Подробнее"]
        XCTAssertTrue(details.waitForExistence(timeout:5))
        details.tap()
        let capture = XCTAttachment(screenshot:XCUIScreen.main.screenshot())
        capture.name = "Failure-details"
        capture.lifetime = .keepAlways
        add(capture)
        close.tap()
        XCTAssertTrue(diagnostics.waitForExistence(timeout:8))
        XCTAssertTrue(settings.isSelected)
        XCTAssertFalse(app.buttons["Скопировано"].exists)
    }

    @MainActor
    func testColdDisclosureWhileLoading() {
        checkColdDisclosure(paused:false)
    }

    @MainActor
    func testColdDisclosureWithPausedShort() {
        checkColdDisclosure(paused:true)
    }

    @MainActor
    private func checkColdDisclosure(paused:Bool) {
        continueAfterFailure = false
        let app = XCUIApplication()
        if paused { app.launchArguments += ["-active-short"] }
        app.launch()
        let shorts = app.buttons["tab.SHORTS"]
        let search = app.buttons["tab.SEARCH"]
        let home = app.buttons["tab.HOME"]
        let author = app.buttons["shorts.author"]
        XCTAssertTrue(shorts.waitForExistence(timeout:25))
        XCTAssertTrue(home.exists && search.exists)
        let left = home.frame.minX
        let right = search.frame.maxX
        shorts.tap()
        XCTAssertTrue(author.waitForExistence(timeout:10))
        let center = paused ? app.buttons["player.RESUME"] : app.descendants(matching:.any)["shorts.loading"]
        if paused {
            XCTAssertTrue(app.buttons["shorts.tapToPause"].waitForExistence(timeout:10))
            app.coordinate(withNormalizedOffset:CGVector(dx:0.5,dy:0.46)).tap()
        }
        XCTAssertTrue(center.waitForExistence(timeout:6))
        for expanded in [false,true,false] {
            // Let the previous spring settle before each tap, including the first one.
            Thread.sleep(forTimeInterval:2.5)
            XCTAssertEqual(app.buttons.matching(identifier:"tab.SEARCH").count,1)
            XCTAssertTrue(shorts.isSelected && shorts.isHittable && search.isHittable)
            XCTAssertEqual(search.frame.maxX,right,accuracy:1)
            XCTAssertEqual(home.exists,expanded)
            XCTAssertEqual((expanded ? home : shorts).frame.minX,left,accuracy:1)
            XCTAssertEqual(center.frame.midX,app.frame.midX,accuracy:1.5)
            XCTAssertEqual(center.frame.midY,app.frame.midY,accuracy:1.5)
            XCTAssertFalse(author.frame.intersects(shorts.frame))
            XCTAssertFalse(author.frame.intersects(search.frame))
            if expanded { XCTAssertLessThan(author.frame.maxY,home.frame.minY) }
            else { XCTAssertEqual(author.frame.midY,shorts.frame.midY,accuracy:1) }
            shorts.tap()
        }
        XCTAssertTrue(home.waitForExistence(timeout:5))
        home.tap()
        XCTAssertTrue(author.waitForNonExistence(timeout:5))
        XCTAssertTrue(home.isSelected && search.isHittable)
    }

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
            let originalBottom = tab.frame.maxY
            if pass == 0 { capture("normal") }
            tab.tap()
            let author = button("shorts.author")
            let title = app.staticTexts["Shorts"].firstMatch
            XCTAssertTrue(title.waitForExistence(timeout:5))
            if app.statusBars.firstMatch.exists {
                XCTAssertGreaterThanOrEqual(title.frame.minY,app.statusBars.firstMatch.frame.maxY)
            }
            XCTAssertEqual(app.buttons.matching(identifier:"shorts.author").count,1)
            XCTAssertEqual(app.buttons.matching(identifier:"tab.SHORTS").count,1)
            XCTAssertTrue(tab.isSelected)
            XCTAssertFalse(app.buttons["shorts.sections"].exists)
            XCTAssertFalse(app.buttons["shorts.search"].exists)
            XCTAssertFalse(author.frame.intersects(tab.frame))
            let search = button("tab.SEARCH")
            XCTAssertLessThan(tab.frame.midX,originalX-20)
            XCTAssertEqual(author.frame.midY,tab.frame.midY,accuracy:4)
            XCTAssertFalse(author.frame.intersects(search.frame))
            XCTAssertFalse(app.buttons["tab.HOME"].exists)
            if pass == 0 { capture("compact") }
            tab.tap()
            _ = button("tab.HOME")
            XCTAssertEqual(tab.frame.midX,originalX,accuracy:6)
            XCTAssertLessThan(author.frame.maxY,tab.frame.minY)
            if pass == 0 {
                capture("expanded")
                tab.tap()
                XCTAssertFalse(app.buttons["player.RESUME"].exists)
            } else {
                let from = app.coordinate(withNormalizedOffset:CGVector(dx:0.30,dy:0.66))
                let to = app.coordinate(withNormalizedOffset:CGVector(dx:0.30,dy:0.30))
                from.press(forDuration:0.05,thenDragTo:to)
            }
            XCTAssertTrue(app.buttons["tab.HOME"].waitForNonExistence(timeout:5))
            XCTAssertTrue(tab.isHittable)
            XCTAssertEqual(author.frame.midY,tab.frame.midY,accuracy:4)
            tab.tap()
            button("tab.HOME").tap()
            let selected = NSPredicate(format:"selected == true")
            let home = XCTNSPredicateExpectation(predicate:selected,object:button("tab.HOME"))
            XCTAssertEqual(XCTWaiter.wait(for:[home],timeout:10),.completed)
            XCTAssertTrue(author.waitForNonExistence(timeout:5))
            XCTAssertEqual(app.buttons.matching(identifier:"tab.SHORTS").count,1)
            XCTAssertEqual(tab.frame.maxY,originalBottom,accuracy:1)
            XCTAssertFalse(app.buttons["shorts.sections"].exists)
        }
    }
}
