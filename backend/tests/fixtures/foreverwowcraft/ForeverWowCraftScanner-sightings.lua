-- A stand-in for WTF/Account/<account>/SavedVariables/ForeverWowCraftScanner.lua holding the
-- sightings the ForeverWowCraft Scanner addon saves: merchants, trainers, recipe scrolls and
-- recipe colours. EVERY VALUE HERE IS INVENTED: no real merchant, character or account.
-- WOWDECK_FIXTURE says so to the engine, which never sends from a file holding it to the real pipe.
WOWDECK_FIXTURE = "invented data for a test"
FWCS_DB = {
	["__chars"] = {
		["FixtureRealm|Fixa"] = {
			["name"] = "Fixa",
			["realm"] = "Fixture Realm",
			["faction"] = "Alliance",
			["t"] = 1796000000,
		},
	},
	["__vendors"] = {
		[1111] = {
			["name"] = "Gästhaus Händler 😀",
			["map"] = 1519,
			["x"] = 0.4531,
			["y"] = 1,
			["t"] = 1796000000,
			["faction"] = "Alliance",
			["build"] = "16001",
			["items"] = {
				[2320] = {
					["price"] = 12.7,
					["stack"] = 1,
					["usable"] = true,
					["t"] = 1796000000,
				},
				[2321] = {
					["price"] = 100,
					["stack"] = 5,
					["n"] = 3,
					["usable"] = false,
					["t"] = 1796000010,
					["cost"] = {
						[100] = 2,
						[20] = 1,
					},
				},
				["Not an id"] = {
					["price"] = 1,
				},
			},
		},
		[2222] = {
			["name"] = "Fixture \"Quoted\" Merchant | pipe",
			["map"] = 1429,
			["x"] = 0.00001234,
			["y"] = 0.123456789,
			["t"] = 1796000020,
			["faction"] = "Horde",
			["items"] = {
			},
		},
		[3333] = {
			["name"] = "No wares table",
		},
	},
	["__trainers"] = {
		[4444] = {
			["name"] = "Fixture Tailor",
			["map"] = 1519,
			["x"] = 0.5,
			["y"] = 0.25,
			["t"] = 1796000030,
			["faction"] = "Alliance",
			["build"] = "16001",
			["skill"] = "Tailoring",
			["teaches"] = {
				["Bolt of Linen Cloth"] = 1,
				["Brown Linen Vest"] = 10.0,
			},
		},
		[5555] = {
			["name"] = "No skill",
			["teaches"] = {
			},
		},
	},
	["__recipes"] = {
		[2582] = {
			["l"] = 1,
			["t"] = 1796000040,
		},
		[4345] = {
			["l"] = 12,
			["t"] = 1796000050,
			["tip"] = {
				1, -- [1]
				12, -- [2]
			},
			["made"] = 4310,
			["madel"] = 14,
		},
		[9999] = {
			["l"] = 0,
			["t"] = 1796000060,
		},
	},
	["__colours"] = {
		[2963] = {
			["o"] = {
				1, -- [1]
				25, -- [2]
			},
			["y"] = {
				26, -- [1]
				40, -- [2]
			},
			["t"] = 1796000070,
		},
		[3914] = {
			["g"] = {
				60, -- [1]
				50, -- [2]
			},
			["t"] = 1796000080,
		},
		[3915] = {
			["x"] = {
				75, -- [1]
				90, -- [2]
			},
			["t"] = 1796000500,
		},
	},
}
