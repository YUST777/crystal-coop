const GAME_URL =
	"https://www.friv.com/z/games/fireboyandwatergirlcrystal/game.html";

document.getElementById("openBtn").addEventListener("click", async () => {
	await chrome.tabs.create({ url: GAME_URL });
	window.close();
});

document.getElementById("joinForm").addEventListener("submit", async (e) => {
	e.preventDefault();
	const raw = document.getElementById("roomCode").value;
	const code = raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
	if (code.length < 3) return;
	await chrome.tabs.create({
		url: `${GAME_URL}?coop=${encodeURIComponent(code)}`,
	});
	window.close();
});
