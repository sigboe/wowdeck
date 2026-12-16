-- A stand-in for WTF/Account/<account>/SavedVariables/ForeverWowCraftScanner.lua as the
-- ForeverWowCraft Scanner addon writes it. EVERY VALUE HERE IS INVENTED: no real scan,
-- character, realm id or account. WOWDECK_FIXTURE says so to the engine, which never sends a
-- scan from a file holding it to the real pipe.
WOWDECK_FIXTURE = "invented data for a test"
FWCS_DB = {
	["__ui"] = {
		["auto"] = true,
	},
	["__realms"] = {
		["CAMWOWEU4Realm1PvE"] = "CAMWOW EU4 Realm 1 PvE",
	},
	["__groups"] = {
		["CAMWOWEU4Realm1PvE"] = {
			"CAMWOWEU4Realm1PvE", -- [1]
			"CAMWOWEU4Realm2PvE", -- [2]
		},
	},
	["__realmids"] = {
		[424242] = "CAMWOW EU4 Realm 1 PvE",
	},
	["__chars"] = {
		["CAMWOWEU4Realm1PvE|Fixa"] = {
			["name"] = "Fixa",
			["realm"] = "CAMWOW EU4 Realm 1 PvE",
			["faction"] = "Horde",
			["t"] = 1796000000,
		},
		["|Fixa"] = {
			["name"] = "Fixa",
			["realm"] = "",
			["faction"] = "Horde",
			["t"] = 1795990000,
		},
	},
	["CAMWOWEU4Realm1PvE|Alliance"] = {
		["__history"] = {
			[2589] = {
				{
					1795900000, -- [1]
					19, -- [2]
					900, -- [3]
				}, -- [1]
			},
		},
		[2589] = {
			["name"] = "Linen Cloth",
			["t"] = 1796000000,
			["complete"] = true,
			["full"] = true,
			["l"] = {
				{
					19, -- [1]
					200, -- [2]
					1, -- [3]
				}, -- [1]
				{
					20, -- [1]
					100, -- [2]
					2, -- [3]
				}, -- [2]
				{
					19, -- [1]
					200, -- [2]
					1, -- [3]
				}, -- [3]
				{
					25, -- [1]
					20, -- [2]
					4, -- [3]
				}, -- [4]
			},
		},
		[2592] = {
			["name"] = "Wool Cloth",
			["t"] = 1796000100,
			["complete"] = true,
			["l"] = {
				{
					0, -- [1]
					10, -- [2]
				}, -- [1]
				{
					95, -- [1]
					20, -- [2]
				}, -- [2]
				{
					90, -- [1]
					20, -- [2]
				}, -- [3]
			},
		},
		[10] = {
			["name"] = "Crème \"Fixture\" Brûlée | 𝄞",
			["t"] = 1796000050,
			["complete"] = true,
			["l"] = {},
		},
		[2996] = {
			["name"] = "Silk Cloth",
			["t"] = 1796000000,
			["complete"] = true,
			["full"] = true,
			["assumed"] = true,
			["l"] = {},
		},
		[4306] = {
			["name"] = "Silk Thread",
			["t"] = 1796000200,
			["complete"] = false,
			["reason"] = "no answer in 8 s",
			["l"] = {},
		},
	},
	["|Horde"] = {
		[2589] = {
			["name"] = "Linen Cloth",
			["t"] = 1795990000,
			["complete"] = true,
			["l"] = {
				{
					21, -- [1]
					20, -- [2]
					3, -- [3]
				}, -- [1]
			},
		},
	},
}
