import { allUrls } from "./shared.js";
import { isDouyinUrl, resolveDouyinShare } from "./platforms/douyin.js";
import { isXhsUrl, resolveXhsShare } from "./platforms/xhs.js";
import { isChannelsUrl, isWechatArticleUrl, isWechatCdnUrl, resolveWechatShare } from "./platforms/wechat.js";

export function detectPlatform(shareText, explicitPlatform) {
  const explicit = String(explicitPlatform || "").toLowerCase();
  if (["douyin", "xhs", "xiaohongshu", "wechat", "weixin", "channels"].includes(explicit)) {
    if (explicit === "douyin") {
      return "douyin";
    }
    if (explicit === "xhs" || explicit === "xiaohongshu") {
      return "xhs";
    }
    return "wechat";
  }

  const urls = allUrls(shareText);
  for (const url of urls) {
    if (isDouyinUrl(url)) {
      return "douyin";
    }
    if (isXhsUrl(url)) {
      return "xhs";
    }
    if (isWechatArticleUrl(url) || isChannelsUrl(url) || isWechatCdnUrl(url)) {
      return "wechat";
    }
  }
  return "";
}

export async function resolvePlatform(shareText, explicitPlatform) {
  const platform = detectPlatform(shareText, explicitPlatform);
  if (platform === "douyin") {
    const video = await resolveDouyinShare(shareText);
    return { platform: "douyin", kind: "single", video };
  }
  if (platform === "xhs") {
    const video = await resolveXhsShare(shareText);
    return { platform: "xiaohongshu", kind: "single", video };
  }
  if (platform === "wechat") {
    const result = await resolveWechatShare(shareText);
    return { platform: "wechat", kind: "wechat", result };
  }
  throw new Error("未识别链接所属平台，目前支持抖音、小红书、微信公众号与视频号");
}
