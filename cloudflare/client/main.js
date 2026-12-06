const FRIV_URL =
	"https://www.friv.com/z/games/fireboyandwatergirlcrystal/game.html";

const form = document.getElementById("joinForm");
const roomInput = document.getElementById("roomInput");
const formError = document.getElementById("formError");

const params = new URLSearchParams(window.location.search);
const preset = params.get("room") || params.get("coop");
if (preset) {
	roomInput.value = preset.toUpperCase();
}

form.addEventListener("submit", (e) => {
	e.preventDefault();
	const code = roomInput.value
		.trim()
		.toUpperCase()
		.replace(/[^A-Z0-9-]/g, "");
	if (code.length < 3) {
		formError.textContent = "Enter a valid room code (at least 3 characters).";
		formError.hidden = false;
		return;
	}
	formError.hidden = true;
	window.open(`${FRIV_URL}?coop=${encodeURIComponent(code)}`, "_blank", "noopener");
});
