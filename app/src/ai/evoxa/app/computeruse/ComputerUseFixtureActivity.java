/*
 * EVOXA 10.0 — Dedicated Deterministic Computer Use Test Fixture Activity
 * Simulates searchable feeds, profile picker gates, scrollable lists, delayed loading spinners,
 * multi-screen navigation, and explicit Send confirmation + cleared composer state on-device.
 */
package ai.evoxa.app.computeruse;

import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.TextWatcher;
import android.util.TypedValue;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

public class ComputerUseFixtureActivity extends Activity {

    private final Handler handler = new Handler(Looper.getMainLooper());
    private TextView statusTv;
    private EditText searchInput;
    private Button searchSubmitBtn;
    private LinearLayout resultsList;
    private LinearLayout profileGateCard;
    private EditText messageInput;
    private Button sendBtn;
    private TextView sentLogTv;
    private ProgressBar loadingSpinner;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        ScrollView scroll = new ScrollView(this);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(0xFF0E101C);
        int p = dp(16);
        root.setPadding(p, dp(42), p, p);

        TextView title = new TextView(this);
        title.setText("EVOXA Computer Use Test Fixture");
        title.setTextColor(0xFFFFFFFF);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        root.addView(title);

        statusTv = new TextView(this);
        statusTv.setText("Screen: Home · Ready");
        statusTv.setTextColor(0xFFA78BFA);
        statusTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        statusTv.setPadding(0, dp(4), 0, dp(12));
        root.addView(statusTv);

        // Optional Profile Picker Gate trigger
        Button profileModeBtn = new Button(this);
        profileModeBtn.setText("Show Profile Picker");
        profileModeBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                profileGateCard.setVisibility(View.VISIBLE);
                statusTv.setText("Screen: Who's watching? (Select Profile)");
            }
        });
        root.addView(profileModeBtn);

        profileGateCard = new LinearLayout(this);
        profileGateCard.setOrientation(LinearLayout.VERTICAL);
        profileGateCard.setVisibility(View.GONE);
        profileGateCard.setBackgroundColor(0xFF191D33);
        profileGateCard.setPadding(p, p, p, p);
        TextView pgTitle = new TextView(this);
        pgTitle.setText("Who's watching?");
        pgTitle.setTextColor(0xFFFFFFFF);
        profileGateCard.addView(pgTitle);
        String[] profiles = {"Pramod", "Guest", "Kids"};
        for (int i = 0; i < profiles.length; i++) {
            final String prof = profiles[i];
            Button pb = new Button(this);
            pb.setText(prof);
            pb.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    profileGateCard.setVisibility(View.GONE);
                    statusTv.setText("Profile selected: " + prof);
                }
            });
            profileGateCard.addView(pb);
        }
        root.addView(profileGateCard);

        // Search row
        LinearLayout searchRow = new LinearLayout(this);
        searchRow.setOrientation(LinearLayout.HORIZONTAL);
        searchRow.setPadding(0, dp(12), 0, dp(8));

        searchInput = new EditText(this);
        searchInput.setHint("Search contacts or titles...");
        searchInput.setTextColor(0xFFFFFFFF);
        searchInput.setHintTextColor(0xFF94A3B8);
        LinearLayout.LayoutParams sLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        searchInput.setLayoutParams(sLp);
        searchRow.addView(searchInput);

        searchSubmitBtn = new Button(this);
        searchSubmitBtn.setText("Search");
        searchSubmitBtn.setContentDescription("Search");
        searchSubmitBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                runDelayedSearch(String.valueOf(searchInput.getText()).trim());
            }
        });
        searchRow.addView(searchSubmitBtn);
        root.addView(searchRow);

        loadingSpinner = new ProgressBar(this);
        loadingSpinner.setVisibility(View.GONE);
        root.addView(loadingSpinner);

        resultsList = new LinearLayout(this);
        resultsList.setOrientation(LinearLayout.VERTICAL);
        root.addView(resultsList);

        searchInput.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) { }
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) { }
            @Override public void afterTextChanged(Editable s) {
                statusTv.setText("Typed search text: " + s);
            }
        });

        // Messaging / Confirmation test section
        TextView msgHeader = new TextView(this);
        msgHeader.setText("Fixture Composer");
        msgHeader.setTextColor(0xFFE2E8F0);
        msgHeader.setPadding(0, dp(18), 0, dp(6));
        root.addView(msgHeader);

        messageInput = new EditText(this);
        messageInput.setHint("Type message...");
        messageInput.setTextColor(0xFFFFFFFF);
        messageInput.setHintTextColor(0xFF94A3B8);
        root.addView(messageInput);

        sendBtn = new Button(this);
        sendBtn.setText("Send");
        sendBtn.setContentDescription("Send message");
        sendBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                String m = String.valueOf(messageInput.getText()).trim();
                if (!m.isEmpty()) {
                    sentLogTv.setText("Sent: " + m);
                    messageInput.setText("");
                    statusTv.setText("Message verified sent");
                }
            }
        });
        root.addView(sendBtn);

        sentLogTv = new TextView(this);
        sentLogTv.setText("No message sent yet");
        sentLogTv.setTextColor(0xFF34D399);
        root.addView(sentLogTv);

        // Scrollable footer items
        for (int i = 1; i <= 14; i++) {
            TextView row = new TextView(this);
            row.setText("Fixture Row Item #" + i);
            row.setTextColor(0xFF94A3B8);
            row.setPadding(0, dp(14), 0, dp(14));
            root.addView(row);
        }

        scroll.addView(root);
        setContentView(scroll);
    }

    private void runDelayedSearch(final String q) {
        resultsList.removeAllViews();
        loadingSpinner.setVisibility(View.VISIBLE);
        statusTv.setText("Loading search results...");
        handler.postDelayed(new Runnable() {
            @Override public void run() {
                loadingSpinner.setVisibility(View.GONE);
                statusTv.setText("Results for: " + q);
                String[] matches = q.toLowerCase().contains("rahul")
                        ? new String[]{"Rahul Sharma (+91 98000 11111)", "Rahul Verma (+91 98000 22222)"}
                        : new String[]{q + " · Official Premiere Info", q + " · Trailer & Cast"};
                for (int i = 0; i < matches.length; i++) {
                    final String item = matches[i];
                    Button b = new Button(ComputerUseFixtureActivity.this);
                    b.setText(item);
                    b.setOnClickListener(new View.OnClickListener() {
                        @Override public void onClick(View v) {
                            statusTv.setText("Opened Detail: " + item);
                        }
                    });
                    resultsList.addView(b);
                }
            }
        }, 250L);
    }

    private int dp(int dp) {
        return Math.round(dp * getResources().getDisplayMetrics().density);
    }
}
