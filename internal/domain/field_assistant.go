package domain

type NameplateField struct {
	Value      *string `json:"value"`
	Confidence float64 `json:"confidence"`
}

type NameplateFields struct {
	Manufacturer NameplateField `json:"manufacturer"`
	Model        NameplateField `json:"model"`
	Serial       NameplateField `json:"serial"`
	Refrigerant  NameplateField `json:"refrigerant"`
	Voltage      NameplateField `json:"voltage"`
}

type Identification struct {
	Fields            NameplateFields `json:"fields"`
	NeedsConfirmation bool            `json:"needs_confirmation"`
	EquipmentModel    *EquipmentModel `json:"equipment_model"`
	ExistingAsset     *AssetRecord    `json:"existing_asset"`
}

type FixDraft struct {
	RootCause  string    `json:"root_cause"`
	Action     string    `json:"action"`
	FaultCodes []string  `json:"fault_codes"`
	PartsUsed  []FixPart `json:"parts_used"`
}
