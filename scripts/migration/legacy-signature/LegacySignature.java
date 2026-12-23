import java.util.Base64;
import java.util.Map;

/** Local stdin transport to the unmodified production verifier. Never take trust material from the export. */
public final class LegacySignature {
    public static void main(String[] args) {
        try {
            if (args.length != 2) throw new IllegalArgumentException();
            int expected = Integer.parseInt(args[1]);
            if (expected < 1 || expected > 4_000_000) throw new IllegalArgumentException();
            byte[] xml = System.in.readNBytes(expected);
            if (xml.length == expected) {
                var response = new SdiSignature().handleRequest(Map.of(
                    "receivedAt", args[0], "xml", Base64.getEncoder().encodeToString(xml)));
                System.out.print(Boolean.TRUE.equals(response.get("valid")) ? "VERIFIED" : "INVALID");
                return;
            }
        } catch (Exception ignored) {
            // Diagnostics may include confidential XML.
        }
        System.exit(1);
    }
}
