# Saltmarsh Outdoor Co.

Saltmarsh sells paddling and camping gear online from a small warehouse in
Biddeford, Maine. A few local outfitters also buy wholesale. Some collect at
the warehouse, others get parcels, and larger orders travel on pallets. The
warehouse coordinator reconciles each wholesale account's dispatches once a
month. The operations lead reviews the receipts and exceptions within five
calendar days of month-end.

Use a fresh local checkout with [the seed's launch instructions](../../README.md#run-blotter).
Sign in as principal and select **Finish setup**. The [profile](profile.json)
holds the values used in this walkthrough and by the integration test.
Follow the [step-up instructions](../../docs/adapt-blotter.md#adapt-blotter-for-a-business)
before saving the public name.

1. In **Clients & templates → Message templates → Firm name**, save
   **Saltmarsh Outdoor Co.** Under **Team & safety → Client portal sign-in →
   Portal branding**, enter `#25604C` and paste `portalBranding.uploadNote`
   from the profile. Visit `/client` to see the name and pine-green accent.
2. Under **Clients & templates → Client fields → Add a field**, enter
   **Fulfillment lane** with key `fulfillment_lane` and type **Choice**. Enter
   `Warehouse pickup, Parcel delivery, Pallet freight` and leave it optional
   so existing clients can be classified later. Under **Add a client**, add
   **Casco Bay Guide Service**, enter the profile's contact name and email,
   and choose **Warehouse pickup**. The client
   list shows the lane. Use workspace **Search** for `Warehouse pickup`, or
   choose **Fulfillment lane** and enter `Warehouse pickup` in **Segments**.
   Use **Download segment CSV** as a principal with an authenticator or
   recovery code. The `field:fulfillment_lane` column contains the saved lane.
3. Under **Job templates → Add a template**, enter the profile's **Wholesale
   shipment review** template, select **Monthly**, and replace the prefilled checklist and
   document requests. Add the warehouse coordinator as a preparer in
   **Team & safety** and use the principal as reviewer for this local example.
   In **Recurring work → Approve a rule**, choose the client and template,
   make the first period the first day of this month, and leave **Only these
   months** blank. Set **Create months ahead** to `0` and **Due, days after
   the period ends** to `5` in place of the form's `20`. Paste the policy
   source from the profile and confirm the rule. Press **Run now** and check
   the new job's deadline in **Jobs**. A December period is due January 5.
4. Open the job, go to **Client documents**, and send a reminder with an
   upload link. Local mail is suppressed. Open the link shown in the job
   in a private window to see Saltmarsh's name, colour and receipt instructions.

The field, template and deadline use Blotter's existing settings. The seed
changes make custom values searchable and exportable, and let owners use
shared branding and their own instructions on upload links. The wholesale
workflow creates review jobs and requests. Order fulfilment and stock records
stay in the store's own system. Other Blotter screens retain the seed's
accounting terminology.
