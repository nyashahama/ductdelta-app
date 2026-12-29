import Foundation

private func sameSupply(_ sent: Record, _ saved: Record, part: Bool) -> Bool {
    let name = part ? "part_number" : "refrigerant"
    guard let label = sent[name] as? String, label == saved[name] as? String else { return false }
    if part {
        // An omitted description comes back as JSON null.
        if sent["description"] == nil || sent["description"] is NSNull {
            if saved["description"] != nil && !(saved["description"] is NSNull) { return false }
        } else {
            guard let text = sent["description"] as? String, text == saved["description"] as? String else {
                return false
            }
        }
    }
    let amounts = part ? ["quantity"] : ["charged_lb", "recovered_lb"]
    return amounts.allSatisfy { key in
        guard let value = sent.number(key)?.doubleValue, value.isFinite else { return false }
        return saved.number(key)?.doubleValue == value
    }
}

// A patch may contain only one field. Never turn a missing or unreadable
// list into an empty list when confirming a technician's explicit removal.
func matchesReportFields(_ sent: Record, _ saved: Record) -> Bool {
    for key in ["root_cause", "action", "service_result", "notes"] where sent[key] != nil {
        if key == "notes", sent[key] is NSNull {
            guard saved[key] is NSNull else { return false }
            continue
        }
        guard let text = sent[key] as? String else { return false }
        let expected = key == "root_cause" || key == "action" ? text.trimmed : text
        guard expected == saved[key] as? String else { return false }
    }
    if let codes = sent["fault_codes"] {
        guard let values = codes as? [String], values == saved["fault_codes"] as? [String] else {
            return false
        }
    }
    for key in ["parts_used", "refrigerant"] where sent[key] != nil {
        guard let rows = sent[key] as? [Record], let reply = saved[key] as? [Record],
            rows.count == reply.count,
            zip(rows, reply).allSatisfy({ sameSupply($0, $1, part: key == "parts_used") })
        else { return false }
    }
    return true
}

func matchesCloseReceipt(_ fix: Record, _ saved: Record, _ user: String?, _ status: Int) -> Bool {
    guard status == 200 || (status == 201 && saved.int("version") == 1) else { return false }
    guard fix.id == saved.id else { return false }
    if let user, saved["confirmed_by"] as? String != user { return false }
    if let value = fix["symptom"] {
        guard let symptom = (value as? String)?.trimmed,
            symptom.isEmpty || saved["symptom"] as? String == symptom
        else { return false }
    }
    let accepted = "accepted_brain_conclusion"
    if fix[accepted] != nil {
        guard let choice = fix.bool(accepted), choice == saved.bool(accepted) else { return false }
    }
    // Replaying a close by report ID can return a later office edit.
    return saved.int("version") > 1 || matchesReportFields(fix, saved)
}
