// Shared by command previews and the Node handler. Never forward arbitrary CLI flags.
function douyinArgs(action, value, min = "", max = "") {
  const positive = n => typeof n === "string" && /^[1-9]\d{0,18}$/.test(n) && BigInt(n) <= 9223372036854775807n;
  switch (action) {
    case "version": return ["--version"];
    case "status": return ["auth", "status"];
    case "begin": return ["auth", "login", "--begin"];
    case "reauth": return ["auth", "login", "--begin", "--force"];
    case "complete": return ["auth", "login", "--complete"];
    case "logout": return ["auth", "logout"];
    case "check": return ["self", "update", "--check"];
    case "update": return ["self", "update"];
    case "videos":
    case "favorites": {
      if (!/^(?:[1-9]|[12]\d|30)$/.test(value)) return null;
      if ((min && !positive(min)) || (max && !positive(max)) || (min && max && BigInt(min) >= BigInt(max))) return null;
      const args = action === "videos" ? ["video", "list"] : ["user", "favorites"];
      args.push("--count", value);
      if (min) args.push("--min-time", min);
      if (max) args.push("--max-time", max);
      return args;
    }
    case "text":
      return positive(value) ? ["video", "text", "--video-id", value] : null;
    default:
      return null;
  }
}

if (typeof module !== "undefined") module.exports = douyinArgs;
