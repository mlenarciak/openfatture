import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import javax.xml.crypto.dsig.CanonicalizationMethod;
import javax.xml.crypto.dsig.DigestMethod;
import javax.xml.crypto.dsig.SignatureMethod;
import javax.xml.crypto.dsig.Transform;
import javax.xml.crypto.dsig.XMLSignatureFactory;
import javax.xml.crypto.dsig.dom.DOMSignContext;
import javax.xml.crypto.dsig.spec.C14NMethodParameterSpec;
import javax.xml.crypto.dsig.spec.TransformParameterSpec;
import javax.xml.crypto.dsig.spec.XPathFilter2ParameterSpec;
import javax.xml.crypto.dsig.spec.XPathType;
import javax.xml.parsers.DocumentBuilderFactory;
import javax.xml.transform.TransformerFactory;
import javax.xml.transform.dom.DOMSource;
import javax.xml.transform.stream.StreamResult;

/** Synthetic keys only. Never packaged with the Lambda. */
public final class SignatureCheck {
    private static byte[] sign(PrivateKey key, X509Certificate cert, String exclude) throws Exception {
        var doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(new ByteArrayInputStream(
            "<Receipt><File>original.xml</File><Amount>12</Amount></Receipt>".getBytes(StandardCharsets.UTF_8)));
        var factory = XMLSignatureFactory.getInstance("DOM");
        var signing = new DOMSignContext(key, doc.getDocumentElement());
        signing.setDefaultNamespacePrefix("ds");
        signing.putNamespacePrefix(Transform.XPATH2, "xf");
        var transform = exclude == null
            ? factory.newTransform(Transform.ENVELOPED, (TransformParameterSpec) null)
            : factory.newTransform(Transform.XPATH2, new XPathFilter2ParameterSpec(List.of(new XPathType(
                exclude, XPathType.Filter.SUBTRACT, Map.of("ds", "http://www.w3.org/2000/09/xmldsig#")))));
        var ref = factory.newReference("", factory.newDigestMethod(DigestMethod.SHA256, null), List.of(transform), null, null);
        var info = factory.newSignedInfo(factory.newCanonicalizationMethod(CanonicalizationMethod.EXCLUSIVE, (C14NMethodParameterSpec) null),
            factory.newSignatureMethod(SignatureMethod.RSA_SHA256, null), List.of(ref));
        var keys = factory.getKeyInfoFactory();
        factory.newXMLSignature(info, keys.newKeyInfo(List.of(keys.newX509Data(List.of(cert))))).sign(signing);
        var out = new ByteArrayOutputStream();
        TransformerFactory.newInstance().newTransformer().transform(new DOMSource(doc), new StreamResult(out));
        return out.toByteArray();
    }
    private static void expect(boolean valid, byte[] input, X509Certificate root, Instant at) throws Exception {
        try {
            SdiSignature.verify(input, at, root.getPublicKey(), root.getSubjectX500Principal());
        } catch (Exception failure) {
            if (valid) throw failure;
            return;
        }
        if (!valid) throw new AssertionError("Unexpected validation");
    }
    public static void main(String[] args) throws Exception {
        char[] password = args[0].toCharArray();
        var store = KeyStore.getInstance("PKCS12");
        try (var in = Files.newInputStream(Path.of("fixture.p12"))) { store.load(in, password); }
        var root = (X509Certificate) store.getCertificate("ca");
        var key = (PrivateKey) store.getKey("signer", password);
        X509Certificate cert;
        try (var in = Files.newInputStream(Path.of("leaf.cer"))) {
            cert = (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(in);
        }
        var at = Instant.now();
        for (String expression : new String[]{null, "/descendant::ds:Signature"}) {
            byte[] xml = sign(key, cert, expression);
            expect(true, xml, root, at);
            expect(false, xml, root, cert.getNotAfter().toInstant().plusSeconds(1));
            String signed = new String(xml, StandardCharsets.UTF_8);
            expect(false, signed.replace("original.xml", "tampered.xml").getBytes(StandardCharsets.UTF_8), root, at);
            expect(false, ("<Wrapper>" + signed.substring(signed.indexOf("<Receipt")) + "</Wrapper>").getBytes(StandardCharsets.UTF_8), root, at);
            if (new SdiSignature().handleRequest(Map.of("xml", Base64.getEncoder().encodeToString(xml), "receivedAt", at.toString())).get("valid"))
                throw new AssertionError("The production verifier must refuse the synthetic CA");
        }
        expect(false, sign(key, cert, "/descendant::ds:Signature | /descendant::Amount"), root, at);
        expect(false, "<!DOCTYPE Receipt SYSTEM 'file:///absent'><Receipt/>".getBytes(StandardCharsets.UTF_8), root, at);
    }
}
