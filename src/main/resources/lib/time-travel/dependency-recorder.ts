import * as contextLib from '/lib/xp/context';
import { NodeVersion } from '/lib/xp/node';
import { runInContext } from '../context/run-in-context';
import { generateUUID } from '../utils/uuid';

// Records what the time travel hooks fetch while a callback runs, so a caller can tell which content a render used,
// and which version of each. The recording id reaches the hooks as a context attribute, the same way time travel
// passes on the requested time. Fetches outside runWithFetchRecording are not recorded.

const RECORDING_ID_ATTRIBUTE = 'timeTravelRecordingId';

export type RecordedFetch = {
    // The key the content was requested with, an id or a path
    nodeKey: string;
    // The repo time travel looked in
    repoId: string;
    // The version time travel picked. Empty if the content did not exist or was not published yet at the time
    version?: (NodeVersion & { repoId: string }) | null;
};

// This module is shared by all requests, and requests run in parallel threads. JS objects are not safe to share
// between threads, so the recordings are kept in Java collections that are, with each fetch as a JSON string.
const ConcurrentHashMap = Java.type('java.util.concurrent.ConcurrentHashMap');
const ConcurrentLinkedQueue = Java.type('java.util.concurrent.ConcurrentLinkedQueue');

const recordings = new ConcurrentHashMap();

export const recordTimeTravelFetch = (fetch: RecordedFetch) => {
    const recordingId = contextLib.get().attributes?.[RECORDING_ID_ATTRIBUTE];
    if (typeof recordingId !== 'string') {
        return;
    }

    recordings.get(recordingId)?.add(JSON.stringify(fetch));
};

export const runWithFetchRecording = <Result>(callback: () => Result) => {
    const recordingId = generateUUID();
    const recording = new ConcurrentLinkedQueue();
    recordings.put(recordingId, recording);

    try {
        const result = runInContext(
            { asCurrentUser: true, attributes: { [RECORDING_ID_ATTRIBUTE]: recordingId } },
            callback
        );

        const fetches: RecordedFetch[] = Java.from(recording.toArray()).map((fetch: string) =>
            JSON.parse(fetch)
        );

        return { result, fetches };
    } finally {
        recordings.remove(recordingId);
    }
};
