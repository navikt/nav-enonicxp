package no.nav.navno.externalarchive;

import java.util.function.Supplier;

import com.google.common.io.ByteSource;

import com.enonic.xp.node.NodeId;
import com.enonic.xp.node.NodeService;
import com.enonic.xp.node.NodeVersionId;
import com.enonic.xp.script.bean.BeanContext;
import com.enonic.xp.script.bean.ScriptBean;
import com.enonic.xp.util.BinaryReference;

/**
 * Reads a binary as it was in one version of a node, in the repository of the current context.
 * <p>
 * lib-node's getBinary has no version parameter in XP 7. It reads the binary from the node as it is now, which gives
 * the current file for an older version, or no file if the current version has no binary with that name.
 */
public final class VersionBinaryReader implements ScriptBean {
    private Supplier<NodeService> nodeService;

    @Override
    public void initialize(final BeanContext context) {
        nodeService = context.getService(NodeService.class);
    }

    /**
     * Returns null if the version has no binary with this reference. Throws if the version is not a version of the
     * node, or if the blob store does not have the bytes of the binary.
     */
    public ByteSource readBinary(final String nodeId, final String versionId, final String binaryReference) {
        return nodeService.get()
            .getBinary(NodeId.from(nodeId), NodeVersionId.from(versionId), BinaryReference.from(binaryReference));
    }
}
