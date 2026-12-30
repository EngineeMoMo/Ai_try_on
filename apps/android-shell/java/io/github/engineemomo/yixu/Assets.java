package io.github.engineemomo.yixu;

import android.content.res.AssetManager;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Answers the page's requests for its own files out of the package, as a web server would. The web app is a set of files under
 * assets/www, and the page believes it came from https://appassets.androidplatform.net: a name that Google keeps for exactly this
 * and that leads nowhere on the internet. A real https origin is what gives a page its storage, its cryptography and its rules
 * about who it may talk to; a page opened from a file has none of them.
 */
final class Assets {
    static final String HOST = "appassets.androidplatform.net";
    static final String ORIGIN = "https://" + HOST;
    /**
     * The rules the server gives the web app (APP_CSP in services/api/app/main.py), with one difference: the server that the person
     * fills in is another origin here, so the page may talk to https addresses. A test keeps the two in step.
     */
    static final String CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self' https:; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
    private static final String FOLDER = "www/";

    private final AssetManager files;

    Assets(AssetManager files) { this.files = files; }

    /** The answer to a request for an address of the app's own origin. Called on a background thread of the web view. */
    WebResourceResponse answer(String method, String path) {
        if (!"GET".equals(method) && !"HEAD".equals(method)) return nothing(405, "Method Not Allowed");
        String name = path == null || path.isEmpty() || path.equals("/") ? "index.html" : path.substring(1);
        if (name.contains("..") || name.contains("//") || name.endsWith("/")) return nothing(404, "Not Found");
        try {
            InputStream content = files.open(FOLDER + name, AssetManager.ACCESS_STREAMING);
            Map<String, String> headers = headers();
            // The page itself is read anew at every start, so that an update of the app is an update of the page.
            if (name.equals("index.html")) headers.put("Cache-Control", "no-cache");
            String type = type(name);
            return new WebResourceResponse(type, text(type) ? "utf-8" : null, 200, "OK", headers, content);
        } catch (IOException missing) { return nothing(404, "Not Found"); }
    }

    /** An empty answer: for what is not in the package, and for a page of another origin that must not be shown in this window. */
    static WebResourceResponse nothing(int status, String words) {
        return new WebResourceResponse("text/plain", "utf-8", status, words, headers(), new ByteArrayInputStream(new byte[0]));
    }

    private static Map<String, String> headers() {
        Map<String, String> headers = new HashMap<>();
        headers.put("Content-Security-Policy", CSP);
        headers.put("X-Content-Type-Options", "nosniff");
        headers.put("X-Frame-Options", "DENY");
        headers.put("Referrer-Policy", "no-referrer");
        return headers;
    }

    private static boolean text(String type) { return type.startsWith("text/") || type.equals("application/json") || type.equals("application/manifest+json") || type.equals("image/svg+xml"); }

    /** What a file is, by the ending of its name. A script must be named as one, or the page refuses to run it. */
    static String type(String name) {
        int dot = name.lastIndexOf('.');
        switch (dot < 0 ? "" : name.substring(dot + 1).toLowerCase(Locale.ROOT)) {
            case "html": return "text/html";
            case "js": case "mjs": return "text/javascript";
            case "css": return "text/css";
            case "json": case "map": return "application/json";
            case "webmanifest": return "application/manifest+json";
            case "txt": return "text/plain";
            case "svg": return "image/svg+xml";
            case "png": return "image/png";
            case "jpg": case "jpeg": return "image/jpeg";
            case "webp": return "image/webp";
            case "gif": return "image/gif";
            case "ico": return "image/x-icon";
            case "woff2": return "font/woff2";
            case "woff": return "font/woff";
            case "ttf": return "font/ttf";
            case "mp4": return "video/mp4";
            case "wasm": return "application/wasm";
            default: return "application/octet-stream";
        }
    }
}
