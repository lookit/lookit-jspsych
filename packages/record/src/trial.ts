import chsTemplates from "@lookit/templates";
import autoBind from "auto-bind";
import {
  JsPsych,
  JsPsychExtension,
  JsPsychExtensionInfo,
  PluginInfo,
  TrialType,
} from "jspsych";
import { version } from "../package.json";
import Recorder from "./recorder";
import { jsPsychPluginWithInfo } from "./types";

// JsPsychExtensionInfo does not allow parameters, so we define them as interfaces and use these to type the arguments passed to extension initialize and on_start functions.
interface Parameters {
  /**
   * Content that should be displayed while the recording is uploading. If null
   * (the default), then the default 'uploading video, please wait...' (or
   * appropriate translation based on 'locale') will be displayed. Use a blank
   * string for no message/content. Otherwise this parameter can be set to a
   * custom string and can contain HTML markup. If you want to embed
   * images/video/audio in this HTML string, be sure to preload the media files
   * with the `preload` plugin and manual preloading. Use a blank string (`""`)
   * for no message/content.
   *
   * @default null
   */
  wait_for_upload_message?: null | string;
  /**
   * Locale code used for translating the default 'uploading video, please
   * wait...' message. This code must be present in the translation files. If
   * the code is not found then English will be used. If the
   * 'wait_for_upload_message' parameter is specified then this value is
   * ignored.
   *
   * @default "en-us"
   */
  locale?: string;
  /**
   * Maximum duration (in seconds) to wait for the trial recording to finish
   * uploading before continuing with the experiment. Default is 10 seconds (set
   * during initialize).
   */
  max_upload_seconds?: null | number;
}

/** This extension allows researchers to record webcam audio/video during trials. */
export default class TrialRecordExtension implements JsPsychExtension {
  public static readonly info: JsPsychExtensionInfo = {
    name: "chs-trial-record-extension",
    version,
    data: {},
  };

  private recorder?: Recorder;
  private pluginName: string | undefined;
  private uploadMsg: null | string = null;
  private locale: string = "en-us";
  private maxUploadSeconds: undefined | null | number = undefined;
  // Wall-clock (performance.now()) timestamp of the trial's start, captured in
  // on_start. The recording's stream-time reference is not set yet at that
  // point (start() is not awaited), so the stream time for this timestamp is
  // computed later, in on_finish, once the reference is known.
  private trialStartTimestamp: number | null = null;

  /**
   * Video recording extension.
   *
   * @param jsPsych - JsPsych object passed into extensions.
   */
  public constructor(private jsPsych: JsPsych) {
    autoBind(this);
  }

  /**
   * Runs on the initialize step for extensions, called when an instance of
   * jsPsych is first initialized through initJsPsych().
   *
   * @param params - Parameters object
   * @param params.wait_for_upload_message - Message to display while waiting
   *   for upload. String or null (default)
   * @param params.locale - Message to display while waiting for upload. String
   *   or null (default).
   */
  public async initialize(params?: Parameters) {
    await new Promise<void>((resolve) => {
      // set parameter defaults
      // use ?? so that a blank string (no message) is kept
      this.uploadMsg = params?.wait_for_upload_message ?? null;
      this.locale = params?.locale ? params.locale : "en-us";
      // null is a valid value - only set default if no parameter value was provided
      this.maxUploadSeconds =
        params?.max_upload_seconds === undefined
          ? 10
          : params.max_upload_seconds;
      resolve();
    });
  }

  /**
   * Runs at the start of a trial.
   *
   * @param startParams - Parameters object
   * @param startParams.wait_for_upload_message - Message to display while
   *   waiting for upload. String or null (default). If given, this will
   *   overwrite the value used during initialization.
   */
  public on_start(startParams?: Parameters) {
    // Capture the trial's start time up front. The stream time for this moment
    // is computed in on_finish (see trialStartTimestamp), by which point the
    // recording's stream-time reference has been set.
    this.trialStartTimestamp = performance.now();
    if (startParams?.wait_for_upload_message !== undefined) {
      this.uploadMsg = startParams.wait_for_upload_message;
    }
    if (startParams?.locale) {
      this.locale = startParams.locale;
    }
    if (startParams?.max_upload_seconds !== undefined) {
      this.maxUploadSeconds = startParams?.max_upload_seconds;
    }
    this.recorder = new Recorder(this.jsPsych);
    this.pluginName = this.getCurrentPluginName();
    this.recorder.start(false, `${this.pluginName}`);
  }

  /** Runs when the trial has loaded. */
  public on_load() {}

  /**
   * Runs when trial has finished.
   *
   * @returns Any data from the trial extension that should be added to the rest
   *   of the trial data.
   */
  public async on_finish() {
    const displayEl = this.jsPsych.getDisplayElement();
    if (this.uploadMsg == null) {
      displayEl.innerHTML = chsTemplates.uploadingVideo({
        type: this.jsPsych.getCurrentTrial().type,
        locale: this.locale,
      } as TrialType<PluginInfo>);
    } else {
      displayEl.innerHTML = this.uploadMsg;
    }
    if (this.recorder) {
      // Compute the stream time at trial start now that the recording's
      // stream-time reference is set. This is the (typically negative) offset
      // between the trial's start and when the recording actually began.
      const trialStartStreamTime =
        this.trialStartTimestamp === null
          ? null
          : this.recorder.getStreamTimeAt(this.trialStartTimestamp);
      // Assemble the recording data before stopping, since stop() resets the
      // recorder and clears some fields (e.g. start_time_source). This is a
      // single-trial (non-session) recording.
      const chs_recording = this.recorder.getChsRecordingData(
        false,
        trialStartStreamTime,
      );
      const { stopped, uploaded } = this.recorder.stop({
        upload_timeout_ms:
          this.maxUploadSeconds !== null ? this.maxUploadSeconds! * 1000 : null,
      });
      try {
        await stopped;
        await uploaded;
        displayEl.innerHTML = "";
        return { chs_recording };
      } catch (err) {
        console.error(
          "TrialRecordExtension: recorder stop/upload failed.",
          err,
        );
        displayEl.innerHTML = "";
        // Still attach the recording data; the upload outcome is recorded
        // separately at experiment on_finish.
        return { chs_recording };
        // TO DO: display translated error msg and/or researcher contact info
      }
    } else {
      displayEl.innerHTML = "";
      return {};
    }
  }

  /**
   * Gets the plugin name for the trial that is being extended. This is same as
   * the "trial_type" value that is stored in the data for this trial.
   *
   * @returns Plugin name string from the plugin class's info.
   */
  private getCurrentPluginName() {
    const current_plugin_class = this.jsPsych.getCurrentTrial().type;
    return (current_plugin_class as jsPsychPluginWithInfo).info.name;
  }
}
