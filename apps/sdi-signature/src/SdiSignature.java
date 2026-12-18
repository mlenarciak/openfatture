import java.io.ByteArrayInputStream;
import java.security.KeyFactory;
import java.security.PublicKey;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.security.spec.X509EncodedKeySpec;
import java.time.Instant;
import java.util.Base64;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import javax.security.auth.x500.X500Principal;
import javax.xml.XMLConstants;
import javax.xml.crypto.URIReferenceException;
import javax.xml.crypto.dsig.CanonicalizationMethod;
import javax.xml.crypto.dsig.DigestMethod;
import javax.xml.crypto.dsig.Reference;
import javax.xml.crypto.dsig.SignatureMethod;
import javax.xml.crypto.dsig.Transform;
import javax.xml.crypto.dsig.XMLSignature;
import javax.xml.crypto.dsig.XMLSignatureFactory;
import javax.xml.crypto.dsig.dom.DOMValidateContext;
import javax.xml.crypto.dsig.spec.XPathFilter2ParameterSpec;
import javax.xml.crypto.dsig.spec.XPathType;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.Element;
import org.xml.sax.helpers.DefaultHandler;

/**
 * Side-effect-free Lambda. The JDK XMLDSig implementation handles SdI's XPath Filter 2 and
 * exclusive canonicalization. Lambda receives the exact receipt, never an S3 URL or a key to fetch.
 * No cloud permissions beyond logs. The caller separately verifies the authenticated envelope,
 * the schema, and all business identifiers. This is not a general invoice signature validator.
 */
public final class SdiSignature {
    private static final String DS = XMLSignature.XMLNS;
    // Public verification key only. CA Agenzia delle Entrate, kit certificate DER SHA-256
    // b2657d27fb5bb14c4eb3b550d58ae7d9833cdc0858fa4701feb5c49c5f8e6f66.
    private static final String PRODUCTION_ROOT = "MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAxWfiiM6ZUR2tQgYNe7pPUwmC5LlfqBi+KAu35Ib6tFeQyZOrYJjZ5JWg2ocBXhh1pNZv40BDVi6rcbYYIp5ZDU4yggBnYiWnHxUJJXE5slW6nr57AWUxd9w9Jqne/chOGCIiMI2T9nN/y5wrmpniWaV4Gy9AK5Ws1RcsTh4Y4pO/xGRky6Mq0M8Ad/gTPyYPQ/HIadocfM0ut2M5sxnV/9LElW6exlud/5VULSht2svuYMq9J1Ql2N0dK/exgrsI/TJftzBifBdpfFcmmPUbMqEztEuncCe27j9SWstMy1YVSzRHMMaaRHsPIzC8X0Jrw9K56YKqJpR2TT/sSoCJ3thOLQFJ5zDyogMXnuMu3Vd+5Vo8OMwhnU/I24V7SYIS1Q6K0SMrUTpAG91oVSJbygxAAY1ec7u55D4xdQg2sX6Rfl3ak/gr2RaAkXv7DWVJ6mZGuhIWRsTqJF4UYlNqTIIKWrOcMuGQKduG/htp6sleUXImn+xCeWexKqnD4qtRX3e4o+lVt/CMqPd8vIjmjvU8qHbIxMDvtVWfR2ELmMKhQRF1rmqauai4J19kf5ZFEt3wrge7voqj9qE8Pc/e+zfcPxQfF+MNAg6BuJGsNXOv0i+bFq8w0WweRYYx/East6Ux302P9BEjx29C+2gRz4jRSrv+YBihAR7MLAVKYukCAwEAAQ==";
    private static final String CA = "CN=CA Agenzia delle Entrate,O=Agenzia delle Entrate,C=IT";
    private static final X500Principal SIGNER = new X500Principal(
        "CN=Sistema Interscambio Fattura PA,OU=Servizi Telematici,O=Agenzia delle Entrate,C=IT");
    private static final Set<String> C14N = Set.of(CanonicalizationMethod.EXCLUSIVE,
        CanonicalizationMethod.INCLUSIVE, CanonicalizationMethod.INCLUSIVE_11);

    public Map<String, Boolean> handleRequest(Map<String, String> input) {
        try {
            Instant received = Instant.parse(input.get("receivedAt"));
            require(!received.isAfter(Instant.now().plusSeconds(120)));
            require(received.isAfter(Instant.parse("2018-12-06T13:53:43Z"))
                && received.isBefore(Instant.parse("2038-12-01T13:53:43Z")));
            PublicKey key = KeyFactory.getInstance("RSA").generatePublic(
                new X509EncodedKeySpec(Base64.getDecoder().decode(PRODUCTION_ROOT)));
            verify(Base64.getDecoder().decode(input.get("xml")), received, key, new X500Principal(CA));
            return Map.of("valid", true);
        } catch (Exception invalid) {
            // Parsing and XMLDSig exceptions can contain signed data.
            return Map.of("valid", false);
        }
    }

    private static void require(boolean valid) {
        if (!valid) throw new IllegalArgumentException("Invalid SdI receipt");
    }

    private static Element single(Element parent, String ns, String name) {
        var elements = parent.getElementsByTagNameNS(ns, name);
        require(elements.getLength() == 1);
        return (Element) elements.item(0);
    }

    private static boolean local(String uri) {
        return uri != null && (uri.isEmpty() || uri.equals("#xpointer(/)") || uri.matches("#[A-Za-z0-9._:-]{1,256}"));
    }

    // Package-private for offline verification of signed fixtures. The Lambda handler never takes a root from the request.
    static void verify(byte[] xml, Instant received, PublicKey caKey, X500Principal caName) throws Exception {
        require(xml.length > 0 && xml.length <= 4_000_000);
        var factory = DocumentBuilderFactory.newInstance();
        factory.setNamespaceAware(true);
        factory.setXIncludeAware(false);
        factory.setExpandEntityReferences(false);
        factory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
        factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        factory.setFeature("http://xml.org/sax/features/external-general-entities", false);
        factory.setFeature("http://xml.org/sax/features/external-parameter-entities", false);
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, "");
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_SCHEMA, "");
        var builder = factory.newDocumentBuilder();
        builder.setErrorHandler(new DefaultHandler());
        var document = builder.parse(new ByteArrayInputStream(xml));
        var root = document.getDocumentElement();
        var signature = single(root, DS, "Signature");
        require(signature.getParentNode() == root);
        var certificate = single(signature, DS, "X509Certificate");
        var der = Base64.getDecoder().decode(certificate.getTextContent().replaceAll("\\s", ""));
        var cert = (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(new ByteArrayInputStream(der));
        require(cert.getBasicConstraints() == -1 && cert.getIssuerX500Principal().equals(caName));
        require(cert.getSubjectX500Principal().equals(SIGNER));
        var usage = cert.getKeyUsage();
        require(usage != null && usage.length >= 2 && usage[1]); // contentCommitment, distinct from the mTLS client
        cert.verify(caKey);
        cert.checkValidity(Date.from(received));
        var ids = new HashSet<String>();
        var nodes = document.getElementsByTagName("*");
        require(nodes.getLength() <= 10000);
        for (int i = 0; i < nodes.getLength(); i++) {
            var element = (Element) nodes.item(i);
            for (String attr : List.of("Id", "id", "ID")) {
                if (element.hasAttribute(attr)) {
                    require(ids.add(element.getAttribute(attr)));
                    element.setIdAttribute(attr, true);
                }
            }
        }
        var signatures = XMLSignatureFactory.getInstance("DOM");
        var context = new DOMValidateContext(cert.getPublicKey(), signature);
        context.setProperty("org.jcp.xml.dsig.secureValidation", Boolean.TRUE);
        var standard = signatures.getURIDereferencer();
        context.setURIDereferencer((reference, ctx) -> {
            if (!local(reference.getURI())) throw new URIReferenceException("External URI");
            return standard.dereference(reference, ctx);
        });
        var signed = signatures.unmarshalXMLSignature(context);
        var info = signed.getSignedInfo();
        require(info.getSignatureMethod().getAlgorithm().equals(SignatureMethod.RSA_SHA256));
        require(C14N.contains(info.getCanonicalizationMethod().getAlgorithm()));
        var references = info.getReferences();
        require(!references.isEmpty() && references.size() <= 8);
        int wholeDocument = 0;
        for (Reference ref : references) {
            require(local(ref.getURI()) && ref.getDigestMethod().getAlgorithm().equals(DigestMethod.SHA256));
            boolean whole = ref.getURI().isEmpty() || ref.getURI().equals("#xpointer(/)");
            if (whole) wholeDocument++;
            else {
                var target = document.getElementById(ref.getURI().substring(1));
                require(target != null && (signature.compareDocumentPosition(target) & Element.DOCUMENT_POSITION_CONTAINED_BY) != 0);
            }
            int exclusions = 0;
            for (Transform transform : ref.getTransforms()) {
                String algorithm = transform.getAlgorithm();
                if (algorithm.equals(Transform.XPATH2)) {
                    // A valid digest over an arbitrary XPath subset would not authenticate the invoice fields.
                    var spec = (XPathFilter2ParameterSpec) transform.getParameterSpec();
                    require(spec.getXPathList().size() == 1);
                    var path = spec.getXPathList().get(0);
                    require(path.getFilter() == XPathType.Filter.SUBTRACT
                        && "/descendant::ds:Signature".equals(path.getExpression().trim()));
                    var xpath = single(signature, Transform.XPATH2, "XPath");
                    require(DS.equals(xpath.lookupNamespaceURI("ds")));
                    exclusions++;
                } else if (algorithm.equals(Transform.ENVELOPED)) {
                    exclusions++;
                } else require(C14N.contains(algorithm));
            }
            require(exclusions == (whole ? 1 : 0));
        }
        require(wholeDocument == 1 && signed.validate(context));
    }
}
