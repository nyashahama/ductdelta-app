import XCTest

@testable import FieldKit

private final class SignInAPI: Transport {
    var failure: Error?
    var codes = [String]()
    var addresses = [String]()
    func send(_ path: String, method: String, token: String, body: Record?, key: String, version: Int) async throws
        -> Record
    {
        XCTAssertEqual(token, "")
        let code = body?.str("code") ?? ""
        XCTAssertEqual(path, code.isEmpty ? "/auth/email/start" : "/auth/email/verify")
        codes.append(code)
        addresses.append(body?.str("email") ?? "")
        if let failure { throw failure }
        return [:]
    }
    func download(_ address: String, token: String) async throws -> Data {
        XCTFail()
        return Data()
    }
    func upload(_ data: Data, slot: Record) async throws { XCTFail() }
    func follow(_ id: String, after: Int, token: String, progress: @escaping @MainActor (String) -> Void)
        async throws
    { XCTFail() }
}

final class SignInRetryTests: XCTestCase {
    func testUnspecifiedLimitsAndExpiryAreIndependent() {
        let wait = ServiceError("Wait", status: 429)
        let request = LoginFailure(wait, verifying: false)
        let verify = LoginFailure(wait, verifying: true)
        XCTAssertEqual(request.seconds, 30)
        XCTAssertEqual(verify.seconds, 1)
        XCTAssertEqual(
            LoginFailure(ServiceError("Wait", status: 429, retryAfter: 90), verifying: false).seconds, 90)
        XCTAssertTrue(LoginFailure.expired(request.message, resend: 0, verify: 2))
        XCTAssertFalse(LoginFailure.expired(verify.message, resend: 0, verify: 2))
        XCTAssertTrue(LoginFailure.expired(verify.message, resend: 12, verify: 0))
        XCTAssertFalse(LoginFailure.expired("No connection.", resend: 0, verify: 0))
        XCTAssertFalse(LoginFailure(ServiceError("Unavailable", status: 401), verifying: false).rejected)
    }

    @MainActor private func form(_ api: SignInAPI) -> FieldModel {
        let workspace = Workspace(origin: "https://field.example.test", api: api, storage: TestStorage())
        let model = FieldModel(workspace: workspace, specs: [:])
        model.set("email", "tech@example.test")
        return model
    }

    @MainActor func testSubmissionUsesTheVisibleAddressAndLastDigit() async {
        let api = SignInAPI()
        let model = form(api)
        let address = model.inputChange("email")
        model.login()
        address("late@example.test")
        while model.busy { await Task.yield() }
        XCTAssertEqual(api.addresses, ["tech@example.test"])
        let code = model.inputChange("code")
        api.failure = URLError(.notConnectedToInternet)
        code("123456")
        code("12345")
        while model.busy { await Task.yield() }
        XCTAssertEqual(api.codes, ["", "123456"])
        XCTAssertEqual(model.field("code"), "123456")
    }

    @MainActor func testDelayedAddressCannotChangeWhereTheCodeWasSent() async {
        let api = SignInAPI()
        let model = form(api)
        let address = model.inputChange("email")
        let done = model.loginSubmit()
        model.login()
        while model.busy { await Task.yield() }
        done()
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.error, "")
        address("old@example.test")
        XCTAssertEqual(model.field("email"), "tech@example.test")
        XCTAssertGreaterThan(model.resendSeconds, 0)
        model.back()
        address("old@example.test")
        XCTAssertEqual(model.field("email"), "tech@example.test")
        let current = model.inputChange("email")
        current("n")
        current("new@example.test")
        XCTAssertEqual(model.field("email"), "new@example.test")
        XCTAssertEqual(model.resendSeconds, 0)
    }

    @MainActor func testCodeFromPreviousAddressCannotSubmitForNextAddress() async {
        let api = SignInAPI()
        let model = form(api)
        model.login()
        while model.busy { await Task.yield() }
        let old = model.inputChange("code")
        model.back()
        old("123")
        XCTAssertEqual(model.field("code"), "")
        model.inputChange("email")("other@example.test")
        model.login()
        while model.busy { await Task.yield() }
        api.failure = ServiceError("Invalid code", status: 401)
        old("123456")
        while model.busy { await Task.yield() }
        XCTAssertEqual(api.codes, ["", ""])
        XCTAssertEqual(model.error, "")
        let current = model.inputChange("code")
        current("987")
        current("987654")
        while model.busy { await Task.yield() }
        XCTAssertEqual(api.codes, ["", "", "987654"])
    }

    @MainActor func testDelayedAutofillCannotResubmitARejectedCode() async {
        let api = SignInAPI()
        let model = form(api)
        model.login()
        while model.busy { await Task.yield() }
        api.failure = ServiceError("Invalid code", status: 401)
        let fill = model.inputChange("code")
        fill("123456")
        while model.busy { await Task.yield() }
        let message = model.error
        fill("123456")
        while model.busy { await Task.yield() }
        XCTAssertEqual(api.codes, ["", "123456"])
        XCTAssertEqual(model.field("code"), "")
        XCTAssertEqual(model.error, message)
        model.inputChange("code")("3")
        XCTAssertEqual(model.field("code"), "3")
        XCTAssertEqual(model.error, "")
    }

    @MainActor func testOnlyRejectedVerificationClearsAndRefocusesCode() async {
        let api = SignInAPI()
        let model = form(api)
        model.login()
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.resendSeconds, 30)
        api.failure = ServiceError("Invalid code", status: 401)
        model.enterCode("123456")
        while model.busy { await Task.yield() }
        XCTAssertTrue(model.codeSent)
        XCTAssertEqual(model.field("code"), "")
        XCTAssertEqual(model.focusRequest, "code")
        XCTAssertFalse(model.error.isEmpty)
        // A focused field can echo the programmatically cleared value as the
        // insertion point is restored in a focused one-time code field.
        let feedback = model.error
        model.focusRequest = ""
        model.enterCode("")
        model.tick(1)
        XCTAssertEqual(model.error, feedback)
        model.enterCode("9")
        XCTAssertTrue(model.error.isEmpty)
        api.failure = URLError(.notConnectedToInternet)
        model.enterCode(model.field("code") + "87654")
        while model.busy { await Task.yield() }
        XCTAssertEqual(api.codes, ["", "123456", "987654"])
        XCTAssertEqual(model.field("code"), "987654")
        api.failure = ServiceError("Wait", status: 429, retryAfter: 7)
        model.login()
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.verifySeconds, 7)
        XCTAssertGreaterThan(model.resendSeconds, 7)
        XCTAssertEqual(model.field("code"), "987654")
        XCTAssertEqual(model.focusRequest, "")
        model.login()
        while model.busy { await Task.yield() }
        XCTAssertEqual(api.codes, ["", "123456", "987654", "987654"])
    }

    @MainActor func testShortRequestLimitStaysWithTheAddress() async {
        let api = SignInAPI()
        let model = form(api)
        api.failure = ServiceError("Wait", status: 429, retryAfter: 5)
        model.login()
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.resendSeconds, 5)
        XCTAssertEqual(model.verifySeconds, 0)
        XCTAssertFalse(model.error.isEmpty)
        XCTAssertFalse(model.error.contains("5 seconds"))
        model.set("email", "another@example.test")
        XCTAssertEqual(model.error, "")
        XCTAssertEqual(model.resendSeconds, 0)
        model.set("email", " Tech@EXAMPLE.test ")
        XCTAssertEqual(model.resendSeconds, 5)
    }
}
